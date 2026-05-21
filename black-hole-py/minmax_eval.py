#!/usr/bin/env python
import argparse
import sys
from black_hole_env.envs.mutable_black_hole_game import Board
from leaderboard import UnifiedModel
from black_hole import bots

def main():
    parser = argparse.ArgumentParser(description="Evaluate a trained Black Hole model against ParameterizableBot at decreasing depths.")
    parser.add_argument("model_path", type=str, help="Path to the model zip file.")
    parser.add_argument("--rounds", type=int, default=30, help="Number of rounds to play per depth (default: 30).")
    args = parser.parse_args()

    model_path = args.model_path
    num_rounds = args.rounds

    print(f"Loading candidate model from {model_path}...")
    try:
        model = UnifiedModel("eval_model", model_path, "eval_hash")
    except Exception as e:
        print(f"Error loading model: {e}")
        sys.exit(1)

    print(f"Model loaded successfully. Model type: {model.model_type}")
    print(f"Starting evaluation against ParameterizableBot from starting_depth 10 down to 1...")

    for depth in range(10, 0, -1):
        print(f"\n========================================")
        print(f"Evaluating at starting_depth = {depth}")
        print(f"========================================")
        
        # Configure ParameterizableBot
        bot = bots.ParameterizableBot(
            initial_algorithm="hug_left",
            starting_depth=depth,
            scorer=bots.win_or_loss,
            shuffle=True
        )

        wins = 0
        losses = 0
        draws = 0

        for r in range(num_rounds):
            board = Board()
            # Even rounds: Model is Player 1 (first mover, turn_val > 0)
            # Odd rounds: Bot is Player 1
            model_is_p1 = (r % 2 == 0)

            while not board.is_game_over():
                next_val = board.next_move()
                is_p1_turn = (next_val > 0)

                if (is_p1_turn and model_is_p1) or (not is_p1_turn and not model_is_p1):
                    # Model's turn
                    action = model.get_action(board, is_player_1=is_p1_turn, deterministic=True)
                else:
                    # Bot's turn
                    action = bot.get_opponent_action(None, None, board)

                board.play_direct(action)

            # Determine game outcome
            final_score = board.score()
            if final_score > 0:
                # Player 1 won
                if model_is_p1:
                    wins += 1
                else:
                    losses += 1
            elif final_score < 0:
                # Player 2 won
                if not model_is_p1:
                    wins += 1
                else:
                    losses += 1
            else:
                draws += 1

            # Print game-by-game trace to show progress
            outcome = "Draw"
            if final_score > 0:
                outcome = "Win" if model_is_p1 else "Loss"
            elif final_score < 0:
                outcome = "Win" if not model_is_p1 else "Loss"
            print(f"Round {r+1:2d}/{num_rounds}: Model as P{1 if model_is_p1 else 2} | Score: {final_score:3d} | Outcome: {outcome}")

        print(f"\nSummary for depth {depth}: Wins={wins}, Draws={draws}, Losses={losses}")
        
        # Win/draw condition: losses < wins + draws
        if losses >= wins + draws:
            print(f"\nEvaluation stopped at depth {depth}. Model lost too many rounds (Losses: {losses} >= Wins+Draws: {wins+draws}).")
            sys.exit(0)
        else:
            print(f"Model passed depth {depth} (Losses: {losses} < Wins+Draws: {wins+draws}). Continuing to depth {depth - 1}...")

    print("\nEvaluation complete! The model successfully beat/drew all depths down to 1!")

if __name__ == "__main__":
    main()
