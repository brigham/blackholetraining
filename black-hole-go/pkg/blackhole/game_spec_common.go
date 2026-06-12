package blackhole

const (
	SymmetryCount     = 6
	MaxNeighbors      = 6
	CellCount         = BoardRows * (BoardRows + 1) / 2
	GameOverPly       = CellCount - 1
	MaxPieceValue     = GameOverPly / 2
	ScoreLimit        = 100
	ScoreTableSize    = ScoreLimit*2 + 1
	ZobristValueCount = MaxPieceValue*2 + 1
	SAFE_SENTINEL_IDX = ZobristValueCount - 1
)
