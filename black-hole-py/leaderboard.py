import argparse
import json
import hashlib
import os
import random
import gymnasium as gym

from sb3_contrib import MaskablePPO
from sb3_contrib.common.wrappers import ActionMasker
import black_hole_env  # noqa: F401 (Registers the environment)
from black_hole_env.wrappers import OpponentWrapper
from black_hole import bots
from black_hole_env.envs.black_hole_game import print_board, _ascii_to_cell, _ROW_COL_TO_INDEX

LEADERBOARD_FILE = "leaderboard.json"
DEFAULT_ELO = 1200
K_FACTOR = 32


def get_file_hash(filepath: str) -> str:
    """Returns the SHA-256 hash of a file."""
    if filepath.startswith("heuristic:"):
        return hashlib.sha256(filepath.encode()).hexdigest()
        
    sha256 = hashlib.sha256()
    with open(filepath, "rb") as f:
        for chunk in iter(lambda: f.read(4096), b""):
            sha256.update(chunk)
    return sha256.hexdigest()


def mask_fn(env: gym.Env):
    """Helper to extract the action mask from the environment."""
    return env.unwrapped.action_masks()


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

    def add_model(self, filepath: str):
        if not filepath.startswith("heuristic:") and not os.path.exists(filepath):
            print(f"Error: File '{filepath}' does not exist.")
            return

        file_hash = get_file_hash(filepath)
        if file_hash in self.data:
            print(f"Model already exists in leaderboard (Elo: {self.data[file_hash]['elo']}).")
            return

        self.data[file_hash] = {
            "filename": filepath,
            "elo": DEFAULT_ELO,
            "wins": 0,
            "losses": 0,
            "draws": 0,
            "games": 0,
            "blocked": []
        }
        self._save()
        print(f"Added '{filepath}' to the leaderboard with hash {file_hash[:8]} and starting Elo {DEFAULT_ELO}.")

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

    def update_elo(self, hash_a: str, hash_b: str, score_a: float):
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

        file_path = manager.data[model_hash]["filename"]
        print(f"Loading Model: {file_path} (Hash: {model_hash[:8]})")
        
        if file_path.startswith("heuristic:"):
            model = bots.create_bot(file_path[len("heuristic:"):])
        else:
            model = MaskablePPO.load(file_path)

        env = gym.make("black_hole_env/BlackHoleEnv-v0")
        env = ActionMasker(env, mask_fn)
        
        obs, info = env.reset()
        done = False
        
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

        while not done:
            board = info.get("board")
            print_board(board)
            print(f"Current Score: {board.score()}")
            
            # Determine whose turn it is
            # In Black Hole, moves alternate 1, -1, 2, -2, ...
            # next_move tells us what the NEXT value to be placed is.
            # If absolute value of next_move is N, it's the 2N-1 or 2N-th move.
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
                action_masks = mask_fn(env)
                if hasattr(model, 'get_opponent_action'):
                    action = model.get_opponent_action(obs, env, board)
                else:
                    action, _ = model.predict(obs, action_masks=action_masks, deterministic=True)
                
                # Convert action to letter for display
                letter = chr(65 + action)
                print(f"Model chose: {letter}")

            obs, reward, terminated, truncated, info = env.step(action)
            done = terminated or truncated

        print_board(info.get("board"))
        final_score = info.get("board").score()
        print(f"\nGame Over! Final Score: {final_score}")
        
        if (final_score > 0 and human_first) or (final_score < 0 and not human_first):
            print("Congratulations! You won!")
        elif final_score == 0:
            print("It's a draw!")
        else:
            print("The model won. Better luck next time!")
        
        env.close()


class ModelArena:
    @staticmethod
    def play_match(manager: LeaderboardManager, hash_a: str, hash_b: str, num_games: int):
        # 1. Verify files haven't been corrupted/overwritten
        if not manager.verify_integrity(hash_a) or not manager.verify_integrity(hash_b):
            return
        
        file_a = manager.data[hash_a]["filename"]
        file_b = manager.data[hash_b]["filename"]
        
        print(f"Loading Model A: {file_a} (Hash: {hash_a[:8]})")
        if file_a.startswith("heuristic:"):
            model_a = bots.create_bot(file_a[len("heuristic:"):])
        else:
            model_a = MaskablePPO.load(file_a)
        
        print(f"Loading Model B: {file_b} (Hash: {hash_b[:8]})")
        if file_b.startswith("heuristic:"):
            model_b = bots.create_bot(file_b[len("heuristic:"):])
        else:
            model_b = MaskablePPO.load(file_b)

        # 2. Setup Opponent callback wrapper for Model B
        def get_opponent_callback(env_instance):
            def model_action_fn(obs, env, board=None, *args, **kwargs):
                if hasattr(model_b, 'get_opponent_action'):
                    return model_b.get_opponent_action(obs, env, board)
                else:
                    action_masks = env.unwrapped.action_masks()
                    # Stochastic moves for variety over 50 games
                    action, _ = model_b.predict(obs, action_masks=action_masks, deterministic=False)
                    return action
            return model_action_fn

        # 3. Setup environment
        env = gym.make("black_hole_env/BlackHoleEnv-v0")
        env = OpponentWrapper(env, get_opponent_callback(env))
        env = ActionMasker(env, mask_fn)

        print(f"\nStarting {num_games} games...")
        
        stats = {"A_wins": 0, "B_wins": 0, "Draws": 0}

        # 4. Play Loop
        for i in range(num_games):
            obs, info = env.reset()
            total_reward = 0
            done = False
            
            while not done:
                action_masks = mask_fn(env)
                
                if hasattr(model_a, 'get_opponent_action'):
                    action = model_a.get_opponent_action(obs, env, info.get('board'))
                else:
                    # Model A also plays stochastically to ensure game variety
                    action, _ = model_a.predict(obs, action_masks=action_masks, deterministic=False)
                    
                obs, reward, terminated, truncated, info = env.step(action)
                total_reward += reward
                done = terminated or truncated

            # Process match outcome (From perspective of Model A)
            if total_reward > 0:
                stats["A_wins"] += 1
                manager.update_elo(hash_a, hash_b, score_a=1.0)
            elif total_reward < 0:
                stats["B_wins"] += 1
                manager.update_elo(hash_a, hash_b, score_a=0.0)
            else:
                stats["Draws"] += 1
                manager.update_elo(hash_a, hash_b, score_a=0.5)
                
            # Print progress bar equivalent
            if (i + 1) % 10 == 0 or (i + 1) == num_games:
                print(f"Game {i + 1}/{num_games} completed.")

        env.close()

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
    parser_play.add_argument("--mode", type=str, choices=["random", "intelligent"], default="intelligent",
                             help="How to pick the models to play. Default is 'intelligent'.")
    parser_play.add_argument("--games", type=int, default=50,
                             help="Number of games to play in the match. Default is 50.")

    # human-eval command
    parser_human = subparsers.add_parser("human-eval", help="Play against a model from the leaderboard.")
    parser_human.add_argument("identifier", type=str, nargs="?", help="Hash or filename of the model to play against.")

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
        hash_a, hash_b = manager.get_matchup(args.mode)
        if not hash_a or not hash_b:
            print("Not enough eligible models in the leaderboard to run a match.")
            print("Use the 'add' command to register more models.")
            return
            
        print(f"Matchmaking ({args.mode}): Preparing to play {hash_a[:8]} vs {hash_b[:8]}")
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


if __name__ == "__main__":
    main()
