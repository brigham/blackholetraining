package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"time"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: strat_curve <cmd> ...")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "value": // JSONL {"moves":[...]} on stdin -> value
		sc := bufio.NewScanner(os.Stdin)
		for sc.Scan() {
			var r struct {
				ID    int    `json:"id"`
				Moves []int8 `json:"moves"`
			}
			json.Unmarshal(sc.Bytes(), &r)
			b := NewBoard()
			for _, m := range r.Moves {
				b.Play(m)
			}
			t := time.Now()
			v := Value(&b)
			fmt.Printf("{\"id\":%d,\"score\":%d,\"sec\":%.3f}\n", r.ID, v, time.Since(t).Seconds())
		}
	default:
		run(os.Args[1], os.Args[2:])
	}
}
