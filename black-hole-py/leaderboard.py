import argparse
import json
import hashlib
import os
import random
import numpy as np
import gymnasium as gym

from sb3_contrib import MaskablePPO
import black_hole_env  # noqa: F401 (Registers the environment)
from black_hole import bots
from black_hole.cnn import BlackHoleCNN
from black_hole_env.envs.black_hole_game import print_board, _ascii_to_cell, _ROW_COL_TO_INDEX

LEADERBOARD_FILE = "leaderboard.json"
DEFAULT_ELO = 1200
K_FACTOR = 32


class UnifiedModel:
    def __init__(self, identifier, filename, model_hash):
        self.identifier = identifier
        self.filename = filename
        self.model_hash = model_hash
        self.is_heuristic = filename.startswith("heuristic:")
        
        if self.is_heuristic:
            self.model = bots.create_bot(filename[len("heuristic:"):])
            self.model_type = "heuristic"
        else:
            self.model = MaskablePPO.load(filename)
            # Detect model type by observation space
            obs_shape = self.model.observation_space.shape
            if obs_shape == (21,):
                self.model_type = "mlp"
            elif obs_shape == (23, 6, 6):
                self.model_type = "cnn"
            else:
                raise ValueError(f"Unknown model architecture with observation shape {obs_shape}")

    def get_action(self, board, is_player_1, deterministic=False):
        """Returns a board index (0-20) for the move."""
        if self.is_heuristic:
            # Heuristics usually take board directly
            # Note: bots.py bots expect (obs, env, board)
            # We'll pass None for obs and env as most don't use them, 
            # or we can generate them if needed.
            # However, looking at bots.py, they often just use 'board'.
            # We need to be careful if they use 'obs'.
            
            # If the bot is Player 2, it should see its own pieces as positive if it uses 'obs'.
            # But mostly they use board. Dangerous cells in board are NOT flipped.
            # bots.py expects the board as is.
            return self.model.get_opponent_action(None, None, board)

        # RL models expect observation where their own pieces are positive
        # If model is Player 1, board is already correct (1-10 are P1, -1 to -10 are P2)
        # If model is Player 2, we must flip the board values for the observation
        
        if self.model_type == "mlp":
            obs = np.array(board.dangerous_cells, dtype=np.int32)
            if not is_player_1:
                obs = -obs
            
            action_masks = np.array([val == 0 for val in board.dangerous_cells], dtype=bool)
            action, _ = self.model.predict(obs, action_masks=action_masks, deterministic=deterministic)
            return int(action)

        elif self.model_type == "cnn":
            # Generate 23x6x6 observation
            cells = np.array(board.dangerous_cells, dtype=np.int8)
            if not is_player_1:
                cells = -cells
            
            cells_as_grid = np.zeros((6, 6), dtype=np.int8)
            cells_as_grid[np.tril_indices(6)] = cells

            # 10 planes for "Self" (pieces 1 through 10)
            self_planes = [(cells_as_grid == i).astype(np.int8) for i in range(1, 11)]
            # 10 planes for "Opponent" (pieces -1 through -10)
            opp_planes = [(cells_as_grid == -i).astype(np.int8) for i in range(1, 11)]
            
            valid_plane = np.tri(6, 6, dtype=np.int8)
            empty_plane = ((cells_as_grid == 0) & (valid_plane == 1)).astype(np.int8)
            
            # Current turn plane
            # In CNN model, it expects turn plane to be relative? 
            # Looking at BlackHolePlaneEnv._get_obs: 
            # turn_plane = np.full((6, 6), 1 if self.board.next_move() > 0 else 0, dtype=np.int8)
            # This seems to be ABSOLUTE turn (P1's turn).
            # But if we flipped cells, we might need to flip turn plane too?
            # Actually, the CNN turn plane in train2.py is 1 if it's P1's turn.
            # If the model is P2, and it's P2's turn, next_move is negative.
            # If we want the model to see itself as the active player...
            # Usually, agents are trained to see themselves as "the one moving".
            # Let's check BlackHolePlaneEnv again.
            turn_val = 1 if board.next_move() > 0 else 0
            turn_plane = np.full((6, 6), turn_val, dtype=np.int8)

            obs = np.array([*self_planes, *opp_planes, empty_plane, valid_plane, turn_plane], dtype=np.int8)
            
            # Action Mask (36 elements)
            empty_grid = (cells_as_grid == 0) & (valid_plane == 1)
            action_masks = empty_grid.flatten()
            
            action, _ = self.model.predict(obs, action_masks=action_masks, deterministic=deterministic)
            
            # Convert 0-35 action to 0-20 board index
            mapping = np.full((6, 6), -1, dtype=np.int8)
            mapping[np.tril_indices(6)] = np.arange(21)
            action_to_board_index = mapping.flatten()
            
            board_action = action_to_board_index[action]
            return int(board_action)


def get_file_hash(filepath: str) -> str:
    """Returns the SHA-256 hash of a file."""
    if filepath.startswith("heuristic:"):
        return hashlib.sha256(filepath.encode()).hexdigest()
        
    sha256 = hashlib.sha256()
    with open(filepath, "rb") as f:
        for chunk in iter(lambda: f.read(4096), b""):
            sha256.update(chunk)
    return sha256.hexdigest()


class LeaderboardManager:
    def __init__(self, filepath=LEADERBOARD_FILE):
        self.filepath = filepath
        self.data = self._load()

    def _load(self):
        if os.path.exists(self.filepath):
            with open(self.filepath, "r") as f:
                return json.load(f)
        return {}

    def _save(self):
        with open(self.filepath, "w") as f:
            json.dump(self.data, f, indent=4)

    def add_model(self, filepath: str, save: bool = True):
        if not filepath.startswith("heuristic:") and not os.path.exists(filepath):
            print(f"Error: File '{filepath}' does not exist.")
            return None

        file_hash = get_file_hash(filepath)
        if file_hash in self.data:
            print(f"Model already exists in leaderboard (Elo: {self.data[file_hash]['elo']}).")
            return file_hash

        self.data[file_hash] = {
            "filename": filepath,
            "elo": DEFAULT_ELO,
            "wins": 0,
            "losses": 0,
            "draws": 0,
            "games": 0,
            "blocked": []
        }
        if save:
            self._save()
            print(f"Added '{filepath}' to the leaderboard with hash {file_hash[:8]} and starting Elo {DEFAULT_ELO}.")
        return file_hash

    def _find_matches(self, identifier: str):
        """Helper to find model hashes matching an identifier."""
        matches = []
        for h, info in self.data.items():
            if h.startswith(identifier) or info["filename"] == identifier:
                matches.append(h)
        return matches

    def remove_model(self, identifier: str):
        """Removes a model by either exact hash or filename prefix."""
        to_remove = self._find_matches(identifier)

        if not to_remove:
            print(f"No models found matching '{identifier}'.")
            return

        for h in to_remove:
            del self.data[h]
            print(f"Removed model {h[:8]}.")
        self._save()

    def add_block(self, identifier_a: str, identifier_b: str):
        """Adds an undirected block between two models."""
        matches_a = self._find_matches(identifier_a)
        matches_b = self._find_matches(identifier_b)

        if not matches_a:
            print(f"No models found matching '{identifier_a}'.")
            return
        if len(matches_a) > 1:
            print(f"Multiple models found matching '{identifier_a}'. Be more specific.")
            return

        if not matches_b:
            print(f"No models found matching '{identifier_b}'.")
            return
        if len(matches_b) > 1:
            print(f"Multiple models found matching '{identifier_b}'. Be more specific.")
            return

        hash_a = matches_a[0]
        hash_b = matches_b[0]

        if hash_a == hash_b:
            print("Cannot block a model from itself.")
            return

        if "blocked" not in self.data[hash_a]:
            self.data[hash_a]["blocked"] = []
        if "blocked" not in self.data[hash_b]:
            self.data[hash_b]["blocked"] = []

        if hash_b not in self.data[hash_a]["blocked"]:
            self.data[hash_a]["blocked"].append(hash_b)
        if hash_a not in self.data[hash_b]["blocked"]:
            self.data[hash_b]["blocked"].append(hash_a)

        self._save()
        print(f"Added undirected block between {hash_a[:8]} and {hash_b[:8]}.")

    def get_matchup(self, mode: str):
        """Returns a tuple of two model hashes to play against each other."""
        hashes = list(self.data.keys())
        if len(hashes) < 2:
            return None, None

        if mode == "random":
            return random.sample(hashes, 2)
        
        elif mode == "intelligent":
            # Pick Model A: The model with the fewest games played
            hashes.sort(key=lambda h: self.data[h]["games"])
            
            for model_a in hashes:
                elo_a = self.data[model_a]["elo"]
                blocked_by_a = self.data[model_a].get("blocked", [])
                
                # Filter out model_a and any blocked models
                remaining_hashes = [
                    h for h in hashes 
                    if h != model_a and h not in blocked_by_a and model_a not in self.data[h].get("blocked", [])
                ]
                
                if remaining_hashes:
                    # Pick Model B: The model closest in Elo to Model A
                    remaining_hashes.sort(key=lambda h: abs(self.data[h]["elo"] - elo_a))
                    model_b = remaining_hashes[0]
                    return model_a, model_b
                    
            return None, None

    def update_elo(self, hash_a: str, hash_b: str, score_a: float, save: bool = True):
        """
        Updates Elo ratings for both models.
        score_a: 1.0 for Win, 0.5 for Draw, 0.0 for Loss
        """
        elo_a = self.data[hash_a]["elo"]
        elo_b = self.data[hash_b]["elo"]

        expected_a = 1 / (1 + 10 ** ((elo_b - elo_a) / 400))
        expected_b = 1 / (1 + 10 ** ((elo_a - elo_b) / 400))

        self.data[hash_a]["elo"] = round(elo_a + K_FACTOR * (score_a - expected_a))
        self.data[hash_b]["elo"] = round(elo_b + K_FACTOR * ((1.0 - score_a) - expected_b))

        self.data[hash_a]["games"] += 1
        self.data[hash_b]["games"] += 1

        if score_a == 1.0:
            self.data[hash_a]["wins"] += 1
            self.data[hash_b]["losses"] += 1
        elif score_a == 0.0:
            self.data[hash_a]["losses"] += 1
            self.data[hash_b]["wins"] += 1
        else:
            self.data[hash_a]["draws"] += 1
            self.data[hash_b]["draws"] += 1

        if save:
            self._save()

    def verify_integrity(self, model_hash: str) -> bool:
        """Ensures the file on disk matches the hash recorded in the leaderboard."""
        filepath = self.data[model_hash]["filename"]
        if filepath.startswith("heuristic:"):
            return True
            
        if not os.path.exists(filepath):
            print(f"Error: {filepath} is missing from disk!")
            return False
        
        current_hash = get_file_hash(filepath)
        if current_hash != model_hash:
            print(f"Error: Integrity check failed for {filepath}!")
            print(f"Expected hash: {model_hash[:8]}... but got {current_hash[:8]}...")
            print("It looks like this model was accidentally overwritten. Please add it as a new model.")
            return False
        return True

    def display(self):
        if not self.data:
            print("Leaderboard is empty.")
            return

        print(f"\n{'Rank':<5} | {'Elo':<6} | {'Hash':<8} | {'W-L-D':<12} | {'Games':<5} | {'Filename'}")
        print("-" * 75)
        
        # Sort by Elo descending
        sorted_models = sorted(self.data.items(), key=lambda item: item[1]["elo"], reverse=True)
        
        for i, (h, stats) in enumerate(sorted_models, 1):
            wld = f"{stats['wins']}-{stats['losses']}-{stats['draws']}"
            print(f"{i:<5} | {stats['elo']:<6} | {h[:8]:<8} | {wld:<12} | {stats['games']:<5} | {stats['filename']}")
        print("\n")


class HumanArena:
    @staticmethod
    def play_human_vs_model(manager: LeaderboardManager, model_hash: str):
        if not manager.verify_integrity(model_hash):
            return

        print(f"Loading Model (Hash: {model_hash[:8]})")
        model = UnifiedModel(model_hash, manager.data[model_hash]["filename"], model_hash)

        from black_hole_env.envs.mutable_black_hole_game import Board
        board = Board()
        
        # Decide who goes first randomly
        human_first = random.choice([True, False])
        if human_first:
            print("\nYou are Player 1 (Numbers 1-10). The model is Player 2 (Numbers -1 to -10).")
        else:
            print("\nThe model is Player 1 (Numbers 1-10). You are Player 2 (Numbers -1 to -10).")
            
        print("Board Coordinates:")
        print("      A")
        print("     B C")
        print("    D E F")
        print("   G H I J")
        print("  K L M N O")
        print(" P Q R S T U")

        while not board.is_game_over():
            print_board(board)
            print(f"Current Score: {board.score()}")
            
            next_val = board.next_move()
            is_human_turn = (next_val > 0) == human_first

            if is_human_turn:
                print(f"\nYour turn (Value to place: {next_val})")
                while True:
                    try:
                        move_input = input("Enter your move (A-U): ").strip().upper()
                        if not move_input:
                            continue
                        cell = _ascii_to_cell(ord(move_input[0]))
                        action = _ROW_COL_TO_INDEX[(cell.row, cell.col)]
                        
                        if board.at_direct(action) != 0:
                            print("That cell is already filled. Try again.")
                            continue
                        break
                    except (ValueError, IndexError, KeyError):
                        print("Invalid move. Enter a letter from A to U.")
            else:
                print(f"\nModel's turn (Value to place: {next_val})...")
                action = model.get_action(board, is_player_1=(next_val > 0), deterministic=True)
                
                # Convert action to letter for display
                letter = chr(65 + action)
                print(f"Model chose: {letter}")

            board.play_direct(action)

        print_board(board)
        final_score = board.score()
        print(f"\nGame Over! Final Score: {final_score}")
        
        if (final_score > 0 and human_first) or (final_score < 0 and not human_first):
            print("Congratulations! You won!")
        elif final_score == 0:
            print("It's a draw!")
        else:
            print("The model won. Better luck next time!")


class ModelArena:
    @staticmethod
    def play_match(manager: LeaderboardManager, hash_a: str, hash_b: str, num_games: int, save: bool = True):
        # 1. Verify files haven't been corrupted/overwritten
        if not manager.verify_integrity(hash_a) or not manager.verify_integrity(hash_b):
            return
        
        print(f"Loading Model A (Hash: {hash_a[:8]})")
        model_a = UnifiedModel(hash_a, manager.data[hash_a]["filename"], hash_a)
        
        print(f"Loading Model B (Hash: {hash_b[:8]})")
        model_b = UnifiedModel(hash_b, manager.data[hash_b]["filename"], hash_b)

        print(f"\nStarting {num_games} games...")
        stats = {"A_wins": 0, "B_wins": 0, "Draws": 0}

        # 2. Play Loop
        for i in range(num_games):
            from black_hole_env.envs.mutable_black_hole_game import Board
            board = Board()
            
            # Alternate who is Player 1 (first mover)
            # Game 0: A is P1, B is P2
            # Game 1: B is P1, A is P2
            a_is_p1 = (i % 2 == 0)
            
            while not board.is_game_over():
                next_val = board.next_move()
                is_p1_turn = (next_val > 0)
                
                if (is_p1_turn and a_is_p1) or (not is_p1_turn and not a_is_p1):
                    # Model A's turn
                    action = model_a.get_action(board, is_player_1=is_p1_turn, deterministic=False)
                else:
                    # Model B's turn
                    action = model_b.get_action(board, is_player_1=is_p1_turn, deterministic=False)
                
                board.play_direct(action)

            # Process match outcome
            final_score = board.score()
            if final_score > 0:
                # Player 1 won
                winner_is_a = a_is_p1
                if winner_is_a:
                    stats["A_wins"] += 1
                    manager.update_elo(hash_a, hash_b, score_a=1.0, save=save)
                else:
                    stats["B_wins"] += 1
                    manager.update_elo(hash_a, hash_b, score_a=0.0, save=save)
            elif final_score < 0:
                # Player 2 won
                winner_is_a = not a_is_p1
                if winner_is_a:
                    stats["A_wins"] += 1
                    manager.update_elo(hash_a, hash_b, score_a=1.0, save=save)
                else:
                    stats["B_wins"] += 1
                    manager.update_elo(hash_a, hash_b, score_a=0.0, save=save)
            else:
                stats["Draws"] += 1
                manager.update_elo(hash_a, hash_b, score_a=0.5, save=save)
                
            # Print progress
            if (i + 1) % 10 == 0 or (i + 1) == num_games:
                print(f"Game {i + 1}/{num_games} completed.")

        print(f"\nMatch Results ({num_games} Games):")
        print(f"Model A ({hash_a[:8]}) Wins: {stats['A_wins']}")
        print(f"Model B ({hash_b[:8]}) Wins: {stats['B_wins']}")
        print(f"Draws: {stats['Draws']}\n")
        
        print("Updated Standings:")
        manager.display()


def main():
    parser = argparse.ArgumentParser(description="Manage and evaluate Black Hole models on an Elo leaderboard.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    # Add command
    parser_add = subparsers.add_parser("add", help="Add a model to the leaderboard.")
    parser_add.add_argument("filepaths", type=str, nargs="+", help="Path(s) to the saved MaskablePPO .zip file(s).")
    parser_add.add_argument("--heuristic", action="store_true", help="Indicates the filepath is a heuristic model name instead of a path.")

    # Remove command
    parser_remove = subparsers.add_parser("remove", help="Remove a model from the leaderboard.")
    parser_remove.add_argument("identifiers", type=str, nargs="+", help="Hash(es) (or beginning of hash) or filename(s) of the model(s) to remove.")

    # List command
    subparsers.add_parser("list", help="Display the leaderboard.")
    
    # Block command
    parser_block = subparsers.add_parser("block", help="Add an undirected block between two models.")
    parser_block.add_argument("identifier_a", type=str, help="Hash or filename of the first model.")
    parser_block.add_argument("identifier_b", type=str, help="Hash or filename of the second model.")

    # Play command
    parser_play = subparsers.add_parser("play", help="Play models against each other to update Elo.")
    parser_play.add_argument("identifier_a", type=str, nargs="?", help="Hash or filename of the first model.")
    parser_play.add_argument("identifier_b", type=str, nargs="?", help="Hash or filename of the second model.")
    parser_play.add_argument("--mode", type=str, choices=["random", "intelligent"], default="intelligent",
                             help="How to pick the models if not specified. Default is 'intelligent'.")
    parser_play.add_argument("--games", type=int, default=50,
                             help="Number of games to play in the match. Default is 50.")

    # human-eval command
    parser_human = subparsers.add_parser("human-eval", help="Play against a model from the leaderboard.")
    parser_human.add_argument("identifier", type=str, nargs="?", help="Hash or filename of the model to play against.")

    # audition command
    parser_audition = subparsers.add_parser("audition", help="Evaluate a candidate model before adding it to the leaderboard.")
    parser_audition.add_argument("filepath", type=str, help="Path to the saved MaskablePPO .zip file.")
    parser_audition.add_argument("--rounds", type=int, default=40, help="Number of match rounds to play. Default is 40.")
    parser_audition.add_argument("--games", type=int, default=50, help="Number of games per round. Default is 50.")
    parser_audition.add_argument("--min-elo", type=int, help="Minimum Elo required to auto-add the model.")
    parser_audition.add_argument("--min-rank", type=int, help="Minimum Rank required to auto-add the model.")

    args = parser.parse_args()
    manager = LeaderboardManager()

    if args.command == "add":
        for filepath in args.filepaths:
            if getattr(args, 'heuristic', False):
                manager.add_model(f"heuristic:{filepath}")
            else:
                manager.add_model(filepath)

    elif args.command == "remove":
        for identifier in args.identifiers:
            manager.remove_model(identifier)

    elif args.command == "list":
        manager.display()
        
    elif args.command == "block":
        manager.add_block(args.identifier_a, args.identifier_b)

    elif args.command == "play":
        if args.identifier_a and args.identifier_b:
            matches_a = manager._find_matches(args.identifier_a)
            matches_b = manager._find_matches(args.identifier_b)
            if not matches_a or not matches_b:
                print("One or both models not found.")
                return
            hash_a, hash_b = matches_a[0], matches_b[0]
        else:
            hash_a, hash_b = manager.get_matchup(args.mode)
            
        if not hash_a or not hash_b:
            print("Not enough eligible models in the leaderboard to run a match.")
            print("Use the 'add' command to register more models.")
            return
            
        print(f"Matchmaking: Preparing to play {hash_a[:8]} vs {hash_b[:8]}")
        ModelArena.play_match(manager, hash_a, hash_b, args.games)

    elif args.command == "human-eval":
        identifier = args.identifier
        if not identifier:
            manager.display()
            identifier = input("Enter the Rank, Hash, or Filename of the model to play against: ").strip()
            
            # Check if user entered a rank
            if identifier.isdigit():
                sorted_models = sorted(manager.data.items(), key=lambda item: item[1]["elo"], reverse=True)
                rank = int(identifier)
                if 1 <= rank <= len(sorted_models):
                    identifier = sorted_models[rank-1][0]

        matches = manager._find_matches(identifier)
        if not matches:
            print(f"No models found matching '{identifier}'.")
            return
        if len(matches) > 1:
            print(f"Multiple models found matching '{identifier}':")
            for m in matches:
                print(f"  {m[:8]} - {manager.data[m]['filename']}")
            print("Be more specific.")
            return
            
        model_hash = matches[0]
        HumanArena.play_human_vs_model(manager, model_hash)

    elif args.command == "audition":
        filepath = args.filepath
        if not os.path.exists(filepath):
            print(f"Error: File '{filepath}' does not exist.")
            return

        # 1. Add model temporarily (don't save)
        candidate_hash = manager.add_model(filepath, save=False)
        if not candidate_hash:
            return

        print(f"Starting audition for candidate model: {filepath} ({candidate_hash[:8]})")
        print(f"Running {args.rounds} rounds of {args.games} games each...")

        # 2. Run match rounds
        for r in range(args.rounds):
            # For audition, we always want the candidate to be one of the players
            # We'll use intelligent matchmaking, but force one model to be candidate
            hashes = list(manager.data.keys())
            if len(hashes) < 2:
                print("Error: Need at least one other model in leaderboard to audition.")
                return

            elo_candidate = manager.data[candidate_hash]["elo"]
            blocked_by_candidate = manager.data[candidate_hash].get("blocked", [])
            
            opponents = [
                h for h in hashes 
                if h != candidate_hash and h not in blocked_by_candidate and candidate_hash not in manager.data[h].get("blocked", [])
            ]
            
            if not opponents:
                print("No eligible opponents found for audition.")
                break
                
            # Pick opponent closest in Elo
            opponents.sort(key=lambda h: abs(manager.data[h]["elo"] - elo_candidate))
            opponent_hash = opponents[0]
            
            print(f"\n--- Round {r+1}/{args.rounds} ---")
            print(f"Matchup: Candidate ({candidate_hash[:8]}, Elo {elo_candidate}) vs {opponent_hash[:8]} (Elo {manager.data[opponent_hash]['elo']})")
            
            ModelArena.play_match(manager, candidate_hash, opponent_hash, args.games, save=False)
            
            # Since ModelArena.play_match updates Elo, we don't need to do it manually here.
            # But we must NOT call manager._save() if we want it to stay temporary.
            # Wait, ModelArena calls manager.update_elo which calls manager._save().
            # I need to fix LeaderboardManager.update_elo to respect a "temporary" flag or just handle it.
            # Actually, let's just NOT save during the whole audition.
            # I'll modify update_elo to take a save flag too.

        # 3. Final evaluation
        final_elo = manager.data[candidate_hash]["elo"]
        # Determine Rank
        sorted_models = sorted(manager.data.items(), key=lambda item: item[1]["elo"], reverse=True)
        final_rank = 1
        for i, (h, _) in enumerate(sorted_models, 1):
            if h == candidate_hash:
                final_rank = i
                break
        
        print("\n" + "="*50)
        print(f"Audition Complete for {filepath}")
        print(f"Final Elo: {final_elo}")
        print(f"Final Rank: {final_rank}/{len(sorted_models)}")
        print("="*50)

        should_add = False
        
        # Check auto-promotion
        if args.min_elo is not None and final_elo >= args.min_elo:
            print(f"Auto-promoting: Elo {final_elo} >= {args.min_elo}")
            should_add = True
        elif args.min_rank is not None and final_rank <= args.min_rank:
            print(f"Auto-promoting: Rank {final_rank} <= {args.min_rank}")
            should_add = True
        else:
            if args.min_elo is not None or args.min_rank is not None:
                print("Thresholds not met. Auto-rejecting.")
                should_add = False
            else:
                choice = input("Do you want to add this model to the leaderboard? (y/n): ").strip().lower()
                should_add = (choice == 'y')

        if should_add:
            # Re-load from disk to ensure we don't have temporary state if we want 
            # (actually the state in manager.data is exactly what we want to save now)
            manager._save()
            print("Model successfully added to the leaderboard.")
        else:
            print("Audition rejected. Model not added.")
            # We don't need to do anything to "remove" it since we never saved.
            # But subsequent runs of the manager will load from the file and it will be gone.


if __name__ == "__main__":
    main()
