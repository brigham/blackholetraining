import subprocess
import sys

def main():
    try:
        import njit2_mutable_black_hole_game
        b = njit2_mutable_black_hole_game.Board()
        print("Board created successfully")
        b.play(0, 0)
        print("Play 1 ok")
        print(f"Score: {b.score()}, Next move: {b.next_move()}")
        
        # Test passing data
        print("Passing data around:")
        data = b.data
        print(f"Is game over? {njit2_mutable_black_hole_game.board_is_game_over(data)}")
        
        result = subprocess.run([sys.executable, '-m', 'pytest', '/Users/brigham/Development/black_hole_env/black_hole_env/envs/mutable_black_hole_game_test.py'], capture_output=True, text=True)
        print("STDOUT:")
        print(result.stdout)
        print("STDERR:")
        print(result.stderr)

    except Exception as e:
        import traceback
        traceback.print_exc()

if __name__ == '__main__':
    main()
