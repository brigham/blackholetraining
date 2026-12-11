package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/brigham/blackholetraining/black-hole-go/pkg/blackhole"
)

const importRowsSuffix = ".bhrows"

func listImportRows(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, entry := range entries {
		if entry.Type().IsRegular() && strings.HasSuffix(entry.Name(), importRowsSuffix) {
			paths = append(paths, filepath.Join(dir, entry.Name()))
		}
	}
	if len(paths) == 0 {
		return nil, fmt.Errorf("no staged rows in %s", dir)
	}
	return paths, nil
}

// The importer stages one ply byte, 21 signed cells, and 21 signed scores per
// row. A score of -128 represents an occupied cell. The engine reconstructs
// its own hash and orientation from the cells.
func readImportRows(path string, fn func(*blackhole.BookEntry, string) error) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	reader := bufio.NewReaderSize(file, 64<<10)
	var row [1 + 2*blackhole.CellCount]byte
	for line := 1; ; line++ {
		_, err := io.ReadFull(reader, row[:])
		if err == io.EOF {
			return nil
		}
		where := fmt.Sprintf("%s row %d", path, line)
		if err != nil {
			return fmt.Errorf("%s: %w", where, err)
		}
		entry, err := importEntry(row)
		if err != nil {
			return fmt.Errorf("%s: %w", where, err)
		}
		if err := fn(&entry, where); err != nil {
			return err
		}
	}
}

func importEntry(row [1 + 2*blackhole.CellCount]byte) (blackhole.BookEntry, error) {
	entry := blackhole.BookEntry{Ply: int8(row[0]), Version: blackhole.OpeningBookVersion}
	for i := range entry.Cells {
		entry.Cells[i] = int8(row[1+i])
	}
	board, err := blackhole.BoardFromCells(entry.Cells[:])
	if err != nil {
		return entry, err
	}
	entry.Hash = fmt.Sprintf("%016x", board.CanonicalHash())
	entry.NextMove = board.NextMove()
	entry.Moves = make([]blackhole.BookMoveScore, 0, blackhole.CellCount-int(board.Filled()))
	for i, cell := range entry.Cells {
		score := int8(row[1+blackhole.CellCount+i])
		if (score == -128) != (cell != 0) {
			return entry, fmt.Errorf("move score at cell %d does not match board occupancy", i)
		}
		if cell != 0 {
			continue
		}
		value := int(score)
		if len(entry.Moves) == 0 || (entry.NextMove > 0 && value > entry.Score) || (entry.NextMove < 0 && value < entry.Score) {
			entry.Score = value
			entry.BestMove = int8(i)
		}
		entry.Moves = append(entry.Moves, blackhole.BookMoveScore{Move: int8(i), Score: value})
	}
	return entry, nil
}
