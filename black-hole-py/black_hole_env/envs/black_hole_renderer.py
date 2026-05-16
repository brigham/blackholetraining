import numpy as np
import pygame


class BlackHoleRenderer:
    BLOCK_WIDTH = 150
    BLOCK_HEIGHT = 50
    WINDOW_SIZE = (BLOCK_WIDTH * 6, BLOCK_HEIGHT * 6)

    def __init__(self, render_mode, render_fps):
        self.render_mode = render_mode
        self.render_fps = render_fps
        self.window = None
        self.clock = None

        if self.render_mode in ["human", "rgb_array"]:
            pygame.init()
            pygame.font.init()
            self.font = pygame.font.Font(None, 36)
            self.small_font = pygame.font.Font(None, 24)

        if self.render_mode == "human":
            pygame.display.init()
            self.window = pygame.display.set_mode(self.WINDOW_SIZE)
            self.clock = pygame.time.Clock()

    def render(self, board, q_values=None):
        if self.render_mode not in ["human", "rgb_array"]:
            return None

        min_q = 0
        max_q = 0
        if q_values is not None:
            valid_qs = [
                q_values[i * (i + 1) // 2 + j]
                for i in range(6) for j in range(i + 1)
                if board.at(i, j) == 0
            ]
            min_q = min(valid_qs) if valid_qs else 0
            max_q = max(valid_qs) if valid_qs else 0

        canvas = pygame.Surface(self.WINDOW_SIZE)
        canvas.fill((255, 255, 255))
        for i in range(6):
            x_offset = (self.WINDOW_SIZE[0] - self.BLOCK_WIDTH * (i + 1)) / 2
            y_offset = self.BLOCK_HEIGHT * i
            for j in range(i + 1):
                cell_value = board.at(i, j)
                action_idx = i * (i + 1) // 2 + j
                if cell_value == 0:
                    if q_values is not None:
                        q_val = q_values[action_idx]
                        norm_q = (q_val - min_q) / (max_q - min_q) if max_q > min_q else 0.5
                        # Heatmap: Blue (low) to Red (high)
                        color = (int(255 * norm_q), 0, int(255 * (1 - norm_q)))
                    else:
                        color = (0, 0, 0)
                elif cell_value > 0:
                    color = (0, 255, 0)
                else:
                    color = (255, 0, 0)
                pygame.draw.rect(
                    canvas,
                    color,
                    pygame.Rect(x_offset + j * self.BLOCK_WIDTH, y_offset, self.BLOCK_WIDTH, self.BLOCK_HEIGHT))
                # Draw the value in white text centered in the block if not zero
                if cell_value != 0:
                    text_surface = self.font.render(str(cell_value), True, (255, 255, 255))
                    center_x = x_offset + j * self.BLOCK_WIDTH + self.BLOCK_WIDTH // 2
                    center_y = y_offset + self.BLOCK_HEIGHT // 2
                    text_rect = text_surface.get_rect(center=(center_x, center_y))
                    canvas.blit(text_surface, text_rect)
                elif q_values is not None:
                    # Draw the Q-value text in empty cells
                    q_val = q_values[action_idx]
                    text_surface = self.small_font.render(f"{q_val:.2f}", True, (255, 255, 255))
                    center_x = x_offset + j * self.BLOCK_WIDTH + self.BLOCK_WIDTH // 2
                    center_y = y_offset + self.BLOCK_HEIGHT // 2
                    text_rect = text_surface.get_rect(center=(center_x, center_y))
                    canvas.blit(text_surface, text_rect)

        # Draw the score in the top left corner in black text
        score_text = f"Score: {board.score()}"
        score_surface = self.font.render(score_text, True, (0, 0, 0))
        canvas.blit(score_surface, (10, 10))

        if self.render_mode == "human":
            # The following line copies our drawings from `canvas` to the visible window
            if self.window is not None:
                self.window.blit(canvas, canvas.get_rect())
            pygame.event.pump()
            pygame.display.update()
            if self.clock is not None:
                self.clock.tick(self.render_fps)
            return None
        else:  # rgb_array
            return np.transpose(
                np.array(pygame.surfarray.pixels3d(canvas)), axes=(1, 0, 2)
            )

    def close(self):
        if self.window is not None:
            pygame.display.quit()
        if self.render_mode in ["human", "rgb_array"]:
            pygame.quit()