"""Policy+value net for the MCTS opening (AlphaZero-lite).

This is a fresh, small two-headed CNN — *not* the SB3 PPO policy. It is trained
supervised on the exact opening book and then run two ways:

  * in Python / ONNX for training + validation, and
  * as a hand-written forward pass in Go (pkg/blackhole/aznet.go) inside the
    existing solver WASM, so the browser ships no ONNX runtime for it.

The observation encoding is obs_version 0 (see BlackHolePlaneEnv._get_obs_v0 and
its Go twin pkg/blackhole/encode.go): 23 planes of 6x6. Keep the three in sync.

Weights are exported in a tiny self-describing binary format ('.bhn') that the Go
loader reads directly; see save_bhn / the Go parser.
"""

from __future__ import annotations

import struct
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

BOARD = 6
CELLS = 21
OBS_PLANES = 23
OBS_PLANES_V1 = 24  # mover-relative encoding; see encode_obs_v1
OBS_PLANES_V2 = 28  # safe-piece + mover-relative + scalar-magnitude; see encode_obs_v2
# Normalizes an exact P1-margin into the net's tanh value range. Chosen so the
# bulk of book margins land inside (-1, 1) without saturating tanh; see
# build_az_dataset's printed stats. Go's net-MCTS uses the same constant to keep
# solver leaves and net leaves in one comparable value space.
VALUE_SCALE = 8.0

# Flat (row-major) indices of the 21 in-board cells within the 6x6 grid, in cell
# order 0..20. cell i -> (row, col) with i = row*(row+1)/2 + col.
_rows, _cols = np.tril_indices(BOARD)
VALID_FLAT = (_rows * BOARD + _cols).astype(np.int64)  # shape (21,)


def _symmetry_perms() -> np.ndarray:
    """The board's 6 symmetries as cell permutations. Each cell has barycentric
    coords (i,j,k) with i+j+k=BOARD-1; the 6 permutations of those coords are the
    triangle's symmetry group. Returns (6, 21) where SYM[s, c] is the new position
    of old cell c under symmetry s. Matches the Go solver's symMaps."""
    import itertools
    coords, idx_of = [], {}
    for row in range(BOARD):
        for col in range(row + 1):
            c = (BOARD - 1 - row, row - col, col)
            idx_of[c] = len(coords)
            coords.append(c)
    perms = []
    for p in itertools.permutations(range(3)):
        sigma = [idx_of[(t[p[0]], t[p[1]], t[p[2]])] for t in coords]
        perms.append(sigma)
    return np.array(perms, dtype=np.int64)


SYM = _symmetry_perms()           # (6, 21): old cell -> new position
SYM_INV = np.argsort(SYM, axis=1)  # inverse perms, for gather-based augmentation


def augment_batch(cells: np.ndarray, policy: np.ndarray, mask: np.ndarray,
                  rng: np.random.Generator):
    """Apply a random board symmetry to each row (cells, policy, mask permute
    together; value/turn are invariant). 6x effective data + a symmetry prior."""
    b = cells.shape[0]
    s = rng.integers(0, SYM.shape[0], size=b)
    gather = SYM_INV[s]  # (B, 21): new[:, j] = old[:, gather[:, j]]
    return (np.take_along_axis(cells, gather, axis=1),
            np.take_along_axis(policy, gather, axis=1),
            np.take_along_axis(mask, gather, axis=1))


def encode_obs_v0(cells: np.ndarray, p1_to_move: np.ndarray) -> np.ndarray:
    """Vectorized v0 encoding.

    cells: (B, 21) int, signed piece values (P1 +k, P2 -k, 0 empty).
    p1_to_move: (B,) in {0, 1}.
    Returns (B, 23, 6, 6) float32, identical to _get_obs_v0 and encode.go.
    """
    b = cells.shape[0]
    grid = np.zeros((b, BOARD, BOARD), dtype=np.int32)
    grid[:, _rows, _cols] = cells
    obs = np.zeros((b, OBS_PLANES, BOARD, BOARD), dtype=np.float32)
    for v in range(1, 11):
        obs[:, v - 1] = grid == v
        obs[:, 10 + v - 1] = grid == -v
    valid = np.zeros((BOARD, BOARD), dtype=np.float32)
    valid[_rows, _cols] = 1.0
    obs[:, 20] = ((grid == 0) & (valid[None] == 1)).astype(np.float32)
    obs[:, 21] = valid[None]
    obs[:, 22] = p1_to_move.reshape(b, 1, 1).astype(np.float32)
    return obs


def encode_obs_v1(cells: np.ndarray, p1_to_move: np.ndarray) -> np.ndarray:
    """Vectorized v1 (mover-relative) encoding, the twin of Go's EncodeObsV1.

    Planes 0-9 / 10-19 hold the mover's / opponent's pieces by value, 20-21
    are empty / valid as in v0, 22 is the seat (1 if the mover is P1, as v0's
    turn plane), and 23 is the value of the mover's next piece / 10.
    Returns (B, 24, 6, 6) float32.
    """
    b = cells.shape[0]
    sign = np.where(p1_to_move == 1, 1, -1).astype(np.int32)
    v0 = encode_obs_v0(cells.astype(np.int32) * sign[:, None], np.ones(b, dtype=np.int8))
    obs = np.zeros((b, OBS_PLANES_V1, BOARD, BOARD), dtype=np.float32)
    obs[:, :22] = v0[:, :22]
    obs[:, 22] = p1_to_move.reshape(b, 1, 1).astype(np.float32)
    nxt = (cells != 0).sum(axis=1) // 2 + 1
    obs[:, 23] = (nxt / 10).reshape(b, 1, 1)
    return obs


def _build_adj_matrix() -> np.ndarray:
    adj = np.zeros((CELLS, CELLS), dtype=np.int32)
    def cell_idx(r, c):
        return r * (r + 1) // 2 + c
    for r in range(BOARD):
        for c in range(r + 1):
            idx = cell_idx(r, c)
            nbrs = []
            if r - 1 >= 0:
                if c - 1 >= 0:
                    nbrs.append(cell_idx(r - 1, c - 1))
                if c <= r - 1:
                    nbrs.append(cell_idx(r - 1, c))
            if c - 1 >= 0:
                nbrs.append(cell_idx(r, c - 1))
            if c + 1 <= r:
                nbrs.append(cell_idx(r, c + 1))
            if r + 1 < BOARD:
                nbrs.append(cell_idx(r + 1, c))
                if c + 1 <= r + 1:
                    nbrs.append(cell_idx(r + 1, c + 1))
            for n in nbrs:
                adj[idx, n] = 1
    return adj


ADJ = _build_adj_matrix()


def encode_obs_v2(cells: np.ndarray, p1_to_move: np.ndarray) -> np.ndarray:
    """Vectorized v2 (safe-piece collapsed) encoding, twin of Go's EncodeObsV2.

    Planes 0-9 / 10-19 hold mover's / opponent's open pieces (openCount > 0),
    20-21 are empty / valid, 22 is seat, 23 is next piece / 10, 24-25 are
    mover / opponent safe pieces (openCount == 0), 26 is signed open piece
    value / 10.0 (+v/10 mover, -v/10 opp, 0 empty/safe), and 27 is mover's
    banked score / 55.0. Returns (B, 28, 6, 6) float32.
    """
    b = cells.shape[0]
    sign = np.where(p1_to_move == 1, 1, -1).astype(np.int32)
    mover_cells = cells.astype(np.int32) * sign[:, None]

    is_empty = (cells == 0).astype(np.int32)
    empty_nb = is_empty @ ADJ
    is_occupied = (cells != 0)
    is_safe = is_occupied & (empty_nb == 0)
    is_open = is_occupied & (empty_nb > 0)

    p1_banked = (cells * is_safe).sum(axis=1).astype(np.float32)
    mover_banked = (p1_banked * sign) / 55.0

    grid = np.zeros((b, BOARD, BOARD), dtype=np.int32)
    grid[:, _rows, _cols] = mover_cells

    open_mask = np.zeros((b, BOARD, BOARD), dtype=bool)
    open_mask[:, _rows, _cols] = is_open

    safe_mask = np.zeros((b, BOARD, BOARD), dtype=bool)
    safe_mask[:, _rows, _cols] = is_safe

    obs = np.zeros((b, OBS_PLANES_V2, BOARD, BOARD), dtype=np.float32)
    for v in range(1, 11):
        obs[:, v - 1] = (grid == v) & open_mask
        obs[:, 10 + v - 1] = (grid == -v) & open_mask

    valid = np.zeros((BOARD, BOARD), dtype=np.float32)
    valid[_rows, _cols] = 1.0
    obs[:, 20] = ((grid == 0) & (valid[None] == 1)).astype(np.float32)
    obs[:, 21] = valid[None]
    obs[:, 22] = p1_to_move.reshape(b, 1, 1).astype(np.float32)
    nxt = (cells != 0).sum(axis=1) // 2 + 1
    obs[:, 23] = (nxt / 10.0).reshape(b, 1, 1)

    obs[:, 24] = ((grid > 0) & safe_mask).astype(np.float32)
    obs[:, 25] = ((grid < 0) & safe_mask).astype(np.float32)

    signed_open = np.zeros((b, BOARD, BOARD), dtype=np.float32)
    signed_open[:, _rows, _cols] = np.where(is_open, mover_cells / 10.0, 0.0)
    obs[:, 26] = signed_open

    obs[:, 27] = mover_banked.reshape(b, 1, 1)
    return obs


def encode_obs(planes: int, cells: np.ndarray, p1_to_move: np.ndarray) -> np.ndarray:
    """Encode for a net with `planes` input channels (v0: 23, v1: 24, v2: 28)."""
    if planes == OBS_PLANES_V2:
        return encode_obs_v2(cells, p1_to_move)
    if planes == OBS_PLANES_V1:
        return encode_obs_v1(cells, p1_to_move)
    return encode_obs_v0(cells, p1_to_move)


def net_planes(net: nn.Module) -> int:
    """Input planes of a net (which encoding it takes)."""
    first = net.stem if hasattr(net, "stem") else net.conv1
    return first.in_channels


class AZNet(nn.Module):
    """Small conv trunk with fully-convolutional policy head + pooled value head.

    Kept deliberately tiny (~55k params) so the Go forward pass is fast and the
    weights blob is a couple hundred KB — far smaller than the opening book and
    with no ONNX runtime shipped.
    """

    # Defaults are the shipped champion (ch=48, value_hidden=48). A wider net
    # (64/128) plus symmetry augmentation was measured and played *worse* — the
    # net is not data-limited here (432k exact positions vs ~55k params), and the
    # wider net is ~2x slower per eval, hurting under the play-time budget.
    def __init__(self, planes: int = OBS_PLANES, ch: int = 48, value_hidden: int = 48,
                 value_ch: int = 1, wdl: bool = False):
        super().__init__()
        self.conv1 = nn.Conv2d(planes, ch, 3, padding=1)
        self.conv2 = nn.Conv2d(ch, ch, 3, padding=1)
        self.conv3 = nn.Conv2d(ch, ch, 3, padding=1)
        self.policy = nn.Conv2d(ch, 1, 1)          # -> (B,1,6,6) spatial logits
        self.value_conv = nn.Conv2d(ch, value_ch, 1)  # -> (B,value_ch,6,6)
        self.value_fc1 = nn.Linear(value_ch * BOARD * BOARD, value_hidden)
        self.value_fc2 = nn.Linear(value_hidden, 1)
        # Optional win/draw/loss logits off the same hidden layer (mover's view).
        self.value_wdl = nn.Linear(value_hidden, 3) if wdl else None
        self.register_buffer("valid_flat", torch.tensor(VALID_FLAT, dtype=torch.long))

    def forward(self, x: torch.Tensor):
        h = F.relu(self.conv1(x))
        h = F.relu(self.conv2(h))
        h = F.relu(self.conv3(h))
        p = self.policy(h).flatten(1)                 # (B,36)
        p = p.index_select(1, self.valid_flat)        # (B,21) raw logits, cell order
        return p, _value_head(self, h)


class AZResNet(nn.Module):
    """Residual-tower variant of AZNet for tabula-rasa training (AlphaHole).

    stem 3x3 conv (planes -> ch) + ReLU, then `blocks` residual blocks
    h = relu(h + c2(relu(c1(h)))), then AZNet's policy and value heads. No
    normalization layers, so the hand-written Go forward pass stays a plain
    conv stack; instead each block's c2 starts at zero (SkipInit-style), making
    every block the identity at init so the tower trains stably without BN.
    """

    def __init__(self, planes: int = OBS_PLANES, ch: int = 64, blocks: int = 6,
                 value_hidden: int = 64, value_ch: int = 1, wdl: bool = False):
        super().__init__()
        self.stem = nn.Conv2d(planes, ch, 3, padding=1)
        self.blocks = nn.ModuleList(_ResBlock(ch) for _ in range(blocks))
        self.policy = nn.Conv2d(ch, 1, 1)
        self.value_conv = nn.Conv2d(ch, value_ch, 1)
        self.value_fc1 = nn.Linear(value_ch * BOARD * BOARD, value_hidden)
        self.value_fc2 = nn.Linear(value_hidden, 1)
        # Optional win/draw/loss logits off the same hidden layer (mover's view).
        self.value_wdl = nn.Linear(value_hidden, 3) if wdl else None
        self.register_buffer("valid_flat", torch.tensor(VALID_FLAT, dtype=torch.long))

    def forward(self, x: torch.Tensor):
        h = F.relu(self.stem(x))
        for blk in self.blocks:
            h = blk(h)
        p = self.policy(h).flatten(1).index_select(1, self.valid_flat)
        return p, _value_head(self, h)


def _value_head(net: nn.Module, h: torch.Tensor) -> torch.Tensor:
    """(B,1) tanh margin value in (-1,1), or (B,4) with the WDL head: column 0
    is the margin value, columns 1-3 the win/draw/loss logits."""
    v = F.relu(net.value_conv(h)).flatten(1)          # (B,value_ch*36)
    v = F.relu(net.value_fc1(v))
    out = torch.tanh(net.value_fc2(v))
    if net.value_wdl is not None:
        out = torch.cat([out, net.value_wdl(v)], dim=1)
    return out


class _ResBlock(nn.Module):
    def __init__(self, ch: int):
        super().__init__()
        self.c1 = nn.Conv2d(ch, ch, 3, padding=1)
        self.c2 = nn.Conv2d(ch, ch, 3, padding=1)
        nn.init.zeros_(self.c2.weight)
        nn.init.zeros_(self.c2.bias)

    def forward(self, h: torch.Tensor) -> torch.Tensor:
        return F.relu(h + self.c2(F.relu(self.c1(h))))


def make_net(arch: str) -> nn.Module:
    """Build a net from an arch string: 'plain' (AZNet, the shipped shape) or
    'res<blocks>x<ch>' (AZResNet), e.g. 'res6x64', optionally suffixed '-v<N>'
    for an N-channel value-head conv (default 1), '-wdl' for a win/draw/loss
    head and/or '-o1' / '-o2' for v1 (mover-relative) or v2 (safe-piece)
    input encoding, e.g. 'plain-v8-wdl-o2'."""
    trunk, *suffixes = arch.split("-")
    value_ch, wdl, planes = 1, False, OBS_PLANES
    for sfx in suffixes:
        if sfx == "wdl" and not wdl:
            wdl = True
        elif sfx == "o2" and planes == OBS_PLANES:
            planes = OBS_PLANES_V2
        elif sfx == "o1" and planes == OBS_PLANES:
            planes = OBS_PLANES_V1
        elif sfx.startswith("v") and sfx[1:].isdigit() and int(sfx[1:]) > 0:
            value_ch = int(sfx[1:])
        else:
            raise ValueError(f"unknown arch {arch!r}")
    if trunk == "plain":
        return AZNet(planes=planes, value_ch=value_ch, wdl=wdl)
    if trunk.startswith("res") and "x" in trunk:
        blocks, ch = (int(t) for t in trunk[3:].split("x"))
        return AZResNet(planes=planes, ch=ch, blocks=blocks, value_hidden=ch, value_ch=value_ch, wdl=wdl)
    raise ValueError(f"unknown arch {arch!r}")


def read_bhn(path: str | Path) -> dict[str, torch.Tensor]:
    """Read a '.bhn' file into a state dict (float tensors only)."""
    state = {}
    with open(path, "rb") as f:
        if f.read(4) != b"BHN1":
            raise ValueError("bad .bhn magic")
        (count,) = struct.unpack("<i", f.read(4))
        for _ in range(count):
            (nlen,) = struct.unpack("<i", f.read(4))
            name = f.read(nlen).decode("utf-8")
            (ndim,) = struct.unpack("<i", f.read(4))
            dims = struct.unpack("<%di" % ndim, f.read(4 * ndim))
            n = int(np.prod(dims)) if ndim else 1
            arr = np.frombuffer(f.read(4 * n), dtype="<f4").reshape(dims).copy()
            state[name] = torch.from_numpy(arr)
    return state


def bhn_arch(state: dict[str, torch.Tensor]) -> str:
    """Infer the arch string of a '.bhn' state dict (see make_net)."""
    if "stem.weight" in state:
        blocks = len({k.split(".")[1] for k in state if k.startswith("blocks.")})
        arch = f"res{blocks}x{state['stem.weight'].shape[0]}"
    else:
        arch = "plain"
    value_ch = state["value_conv.weight"].shape[0]
    if value_ch > 1:
        arch += f"-v{value_ch}"
    if "value_wdl.weight" in state:
        arch += "-wdl"
    first = state["stem.weight"] if "stem.weight" in state else state["conv1.weight"]
    if first.shape[1] == OBS_PLANES_V2:
        return arch + "-o2"
    if first.shape[1] == OBS_PLANES_V1:
        return arch + "-o1"
    return arch


def net_from_bhn(path: str | Path) -> nn.Module:
    """Build the right net class for a '.bhn' file and load its weights."""
    state = read_bhn(path)
    hidden = state["value_fc1.weight"].shape[0]
    value_ch = state["value_conv.weight"].shape[0]
    wdl = "value_wdl.weight" in state
    planes = (state["stem.weight"] if "stem.weight" in state else state["conv1.weight"]).shape[1]
    if "stem.weight" in state:
        blocks = len({k.split(".")[1] for k in state if k.startswith("blocks.")})
        net = AZResNet(planes=planes, ch=state["stem.weight"].shape[0], blocks=blocks,
                       value_hidden=hidden, value_ch=value_ch, wdl=wdl)
    else:
        net = AZNet(planes=planes, ch=state["conv1.weight"].shape[0], value_hidden=hidden,
                    value_ch=value_ch, wdl=wdl)
    missing, unexpected = net.load_state_dict(state, strict=False)
    if unexpected or [k for k in missing if k != "valid_flat"]:
        raise ValueError(f"{path}: missing {missing}, unexpected {unexpected}")
    return net


def load_bhn(model: nn.Module, path: str | Path) -> None:
    """Load '.bhn' weights into model (inverse of save_bhn), for warm-starting
    self-play from the current net. Non-float buffers (e.g. valid_flat) keep
    their initialized values via strict=False."""
    model.load_state_dict(read_bhn(path), strict=False)


def save_bhn(model: nn.Module, path: str | Path) -> None:
    """Write model weights to the '.bhn' binary the Go loader reads.

    Format (all little-endian):
      magic 'BHN1'
      int32 tensor_count
      per tensor: int32 name_len, name bytes, int32 ndim, ndim*int32 dims,
                  prod(dims)*float32 data (C order)
    """
    items = [(k, v) for k, v in model.state_dict().items() if v.dtype.is_floating_point]
    with open(path, "wb") as f:
        f.write(b"BHN1")
        f.write(struct.pack("<i", len(items)))
        for name, tensor in items:
            arr = tensor.detach().cpu().numpy().astype("<f4")
            nb = name.encode("utf-8")
            f.write(struct.pack("<i", len(nb)))
            f.write(nb)
            f.write(struct.pack("<i", arr.ndim))
            f.write(struct.pack("<%di" % arr.ndim, *arr.shape))
            f.write(arr.tobytes(order="C"))
