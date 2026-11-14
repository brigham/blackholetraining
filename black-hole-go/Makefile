GO ?= go
BIN_DIR := bin

NATIVE_CMDS := arena blackhole bookviz eval_solved evaluate_position gap_label labeled_eval mcts mcts_eval perf play proof_tree selfplay solve solve_v2 solve_v3 solve_v4 test_neighbors

.PHONY: all build help clean test proof-tree wasm linux linux_v4 deploy-v4 describe-v4 status-v4 $(NATIVE_CMDS)

all: build

build: $(NATIVE_CMDS)

GIT_COMMIT := $(shell git rev-parse --short HEAD 2>/dev/null || echo unknown)
LDFLAGS := -X main.gitCommit=$(GIT_COMMIT)

$(BIN_DIR):
	mkdir -p $(BIN_DIR)

$(NATIVE_CMDS): | $(BIN_DIR)
	$(GO) build -ldflags "$(LDFLAGS)" -o $(BIN_DIR)/$@ ./cmd/$@

wasm: | $(BIN_DIR)
	GOOS=js GOARCH=wasm $(GO) build -tags smallgame -o $(BIN_DIR)/solver.wasm ./cmd/wasm

linux: | $(BIN_DIR)
	GOOS=linux GOARCH=amd64 $(GO) build -o $(BIN_DIR)/solve_linux ./cmd/solve_v3

linux_v4: | $(BIN_DIR)
	GOOS=linux GOARCH=amd64 $(GO) build -o $(BIN_DIR)/solve_v4_linux ./cmd/solve_v4

deploy-v4: solve_v4
	./scripts/deploy_v4.sh

describe-v4:
	./scripts/manage_v4.sh describe

status-v4:
	./scripts/manage_v4.sh status

test:
	$(GO) test ./...

# Blog animation data: every opening and player-2 reply, played out perfectly.
proof-tree: proof_tree
	$(BIN_DIR)/proof_tree

clean:
	rm -rf $(BIN_DIR)

help:
	@printf 'Available targets:\n'
	@printf '  all, build          Build all native command binaries into $(BIN_DIR)/\n'
	@printf '  $(NATIVE_CMDS)\n'
	@printf '                      Build one native command into $(BIN_DIR)/\n'
	@printf '  proof-tree          Write ../docs/proof-tree.json (blog proof-tree animation data)\n'
	@printf '  wasm                Build cmd/wasm into $(BIN_DIR)/solver.wasm\n'
	@printf '  linux               Build cmd/solve_v3 for linux/amd64 into $(BIN_DIR)/solve_linux\n'
	@printf '  deploy-v4           Build and deploy solve_v4 using scripts/solve_v4.env\n'
	@printf '  describe-v4         Describe the configured GCP Batch job\n'
	@printf '  status-v4           Show solve_v4 result progress for the configured bucket\n'
	@printf '  test                Run go test ./...\n'
	@printf '  clean               Remove $(BIN_DIR)/\n'
