package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
)

// cmdChoose serves one strategy's moves to another process (e.g. cmd/arena's
// strat player): each stdin line is {"moves":[...]} (the game so far, cell
// indices in play order) and gets back {"move":m}, flushed per line.
func cmdChoose(args []string) {
	fs := flag.NewFlagSet("choose", flag.ExitOnError)
	name := fs.String("s", "rule", "strategy (see strategyByName)")
	seed := fs.Int64("seed", 0, "tie-break seed for strategies that take one (0 = first candidate)")
	fs.Parse(args)
	s := strategyByName(*name)
	if ws, ok := s.(interface{ WithSeed(int64) Strategy }); ok && *seed != 0 {
		s = ws.WithSeed(*seed)
	}
	in := bufio.NewScanner(os.Stdin)
	out := bufio.NewWriter(os.Stdout)
	for in.Scan() {
		var req struct {
			Moves []int8 `json:"moves"`
		}
		if err := json.Unmarshal(in.Bytes(), &req); err != nil {
			fmt.Fprintln(os.Stderr, "choose:", err)
			os.Exit(1)
		}
		b := NewBoard()
		for _, m := range req.Moves {
			b.Play(m)
		}
		fmt.Fprintf(out, "{\"move\":%d}\n", s.Choose(&b))
		out.Flush()
	}
}
