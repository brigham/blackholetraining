package main

import (
	"os"
	"time"
	"runtime"
	"sync"
	"flag"
	"fmt"
	"sort"
	"strings"
)

// bookWalk walks every line the strategy can reach (opponent unrestricted)
// up to the exact-tail switch, which must be at ply <= 6 so all values come
// from the book. Returns the number of own decisions whose chosen child has
// own-perspective value < target (the walk does not continue below them),
// the number of decisions, and the worst leaf value.
func bookWalk(st Strategy, seat int8, tail, target int) (fails, decs, worst int) {
	worst = Inf
	var rec func(b *Board)
	rec = func(b *Board) {
		next := int(b.Ply)
		if b.Mover() != seat {
			next++
		}
		if next >= Plies-tail { // all remaining own moves are exact
			if v := int(seat) * FastValue(b); v < worst {
				worst = v
			}
			return
		}
		if b.Mover() == seat {
			decs++
			c := st.Choose(b)
			b.Play(c)
			if int(seat)*FastValue(b) < target {
				fails++
				if v := int(seat) * FastValue(b); v < worst {
					worst = v
				}
			} else {
				rec(b)
			}
			b.Undo()
			return
		}
		for _, c := range b.Moves(nil) {
			b.Play(c)
			rec(b)
			b.Undo()
		}
	}
	b := NewBoard()
	rec(&b)
	return
}

func cmdRuleSearch(args []string) {
	fs := flag.NewFlagSet("rulesearch", flag.ExitOnError)
	seat := fs.Int("seat", 1, "1 or 2")
	tail := fs.Int("tail", 14, "exact tail (switch ply must be <= 6)")
	target := fs.Int("target", 1, "own-perspective target")
	maxLen := fs.Int("len", 2, "max rule list length")
	top := fs.Int("top", 15, "show best N")
	open := fs.String("open", "", "comma list of forced openings to try (P1), e.g. 0,1,3,4,7")
	show := fs.String("show", "", "instead of searching: print failing decisions of this rule spec")
	fs.Parse(args)
	loadBook()
	sg := int8(1)
	if *seat == 2 {
		sg = -1
	}
	if *show != "" {
		showFails(parseLex(*show), sg, *tail, *target)
		return
	}
	opens := []string{""}
	for _, o := range parseInts(*open) {
		opens = append(opens, fmt.Sprintf("open%d+", o))
	}
	var atoms []string
	for _, k := range ruleKeys {
		atoms = append(atoms, k.name, "-"+k.name)
	}
	type res struct {
		spec              string
		fails, decs, worst int
	}
	var specs []string
	var gen func(prefix []string)
	gen = func(prefix []string) {
		if len(prefix) > 0 {
			for _, o := range opens {
				specs = append(specs, o+strings.Join(prefix, "+"))
			}
		}
		if len(prefix) == *maxLen {
			return
		}
		for _, a := range atoms {
			dup := false
			for _, p := range prefix {
				if strings.TrimPrefix(p, "-") == strings.TrimPrefix(a, "-") {
					dup = true
				}
			}
			if !dup {
				gen(append(append([]string(nil), prefix...), a))
			}
		}
	}
	gen(nil)
	all := make([]res, len(specs))
	var wg sync.WaitGroup
	jobs := make(chan int, 1024)
	for w := 0; w < runtime.NumCPU(); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				f, d, wv := bookWalk(parseLex(specs[i]), sg, *tail, *target)
				all[i] = res{specs[i], f, d, wv}
			}
		}()
	}
	for i := range specs {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	sort.SliceStable(all, func(i, j int) bool {
		if all[i].fails != all[j].fails {
			return all[i].fails < all[j].fails
		}
		return len(all[i].spec) < len(all[j].spec)
	})
	for i := 0; i < *top && i < len(all); i++ {
		r := all[i]
		fmt.Printf("fails=%d/%d worst=%d  %s\n", r.fails, r.decs, r.worst, r.spec)
	}
}

func showFails(st Strategy, seat int8, tail, target int) {
	var rec func(b *Board)
	rec = func(b *Board) {
		if b.Mover() == seat {
			if int(b.Ply) >= Plies-tail {
				return
			}
			c := st.Choose(b)
			b.Play(c)
			v := int(seat) * FastValue(b)
			b.Undo()
			if v < target {
				fmt.Printf("line %v: chose %d (value %d)\n", b.Hist[:b.Ply], c, v)
				vals := childValues(b)
				printBoard(b, &vals, c)
				return
			}
			b.Play(c)
			rec(b)
			b.Undo()
			return
		}
		for _, c := range b.Moves(nil) {
			b.Play(c)
			rec(b)
			b.Undo()
		}
	}
	b := NewBoard()
	rec(&b)
}

// printBoard shows pieces, and for empty cells the exact child value (own
// perspective) — '*' marks the chosen cell.
func printBoard(b *Board, vals *[Cells]int8, chosen int8) {
	s := int(b.Mover())
	for r := 0; r < Rows; r++ {
		line := strings.Repeat("  ", Rows-1-r)
		for c := 0; c <= r; c++ {
			i := idxRC(r, c)
			switch {
			case b.Cell[i] != 0:
				line += fmt.Sprintf("  %+3d", b.Cell[i])
			case vals != nil && vals[i] != Inf:
				m := " "
				if int8(i) == chosen {
					m = "*"
				}
				line += fmt.Sprintf(" %s(%d)", m, s*int(vals[i]))
			default:
				line += "    ."
			}
		}
		fmt.Println(line)
	}
}

// cmdRuleScan: like rulesearch but for any tail, using exact fail-fast
// verification ("guarantees >= target?") with a per-rule time limit.
func cmdRuleScan(args []string) {
	fs := flag.NewFlagSet("rulescan", flag.ExitOnError)
	seat := fs.Int("seat", 1, "1 or 2")
	tail := fs.Int("tail", 10, "exact tail")
	target := fs.Int("target", -1, "own-perspective target")
	maxLen := fs.Int("len", 2, "max rule list length")
	open := fs.String("open", "", "forced openings to also try (P1)")
	limit := fs.Float64("limit", 60, "seconds per rule before giving up")
	only := fs.String("specs", "", "semicolon-separated specs to test instead of enumerating")
	fs.Parse(args)
	loadBook()
	sg := int8(1)
	if *seat == 2 {
		sg = -1
	}
	var specs []string
	if *only != "" {
		specs = strings.Split(*only, ";")
	} else {
		opens := []string{""}
		for _, o := range parseInts(*open) {
			opens = append(opens, fmt.Sprintf("open%d+", o))
		}
		var atoms []string
		for _, k := range ruleKeys {
			atoms = append(atoms, k.name, "-"+k.name)
		}
		var gen func(prefix []string)
		gen = func(prefix []string) {
			if len(prefix) > 0 {
				for _, o := range opens {
					specs = append(specs, o+strings.Join(prefix, "+"))
				}
			}
			if len(prefix) == *maxLen {
				return
			}
			for _, a := range atoms {
				dup := false
				for _, p := range prefix {
					if strings.TrimPrefix(p, "-") == strings.TrimPrefix(a, "-") {
						dup = true
					}
				}
				if !dup {
					gen(append(append([]string(nil), prefix...), a))
				}
			}
		}
		gen(nil)
	}
	fmt.Fprintf(os.Stderr, "rulescan: %d specs, seat %d tail %d target %d\n", len(specs), *seat, *tail, *target)
	pass, fail, unk := 0, 0, 0
	var cex [][]int8 // opponent move sequences from earlier counterexamples
	for i, spec := range specs {
		st := parseLex(spec)
		if line, v, ok := probeCex(st, sg, *tail, *target, cex); ok {
			fail++
			fmt.Printf("FAIL %s worst<=%d sec=0 witness=%v (probe)\n", spec, v, line)
			continue
		}
		verifyDeadline = time.Now().Add(time.Duration(*limit * float64(time.Second)))
		r := Verify(st, sg, *tail, *target-1)
		if !r.Aborted && r.Worst < *target && len(r.Witness) > 0 {
			var opp []int8
			for k, c := range r.Witness {
				if (k%2 == 0) != (sg > 0) {
					opp = append(opp, c)
				}
			}
			cex = append(cex, opp)
		}
		status := "FAIL"
		switch {
		case r.Aborted:
			status = "UNKNOWN"
			unk++
		case r.Worst >= *target:
			status = "PASS"
			pass++
		default:
			fail++
		}
		fmt.Printf("%s %s worst<=%d sec=%.1f witness=%v\n", status, spec, r.Worst, r.Seconds, r.Witness)
		if i%50 == 49 {
			fmt.Fprintf(os.Stderr, "  %d/%d: pass %d fail %d unknown %d\n", i+1, len(specs), pass, fail, unk)
		}
	}
	fmt.Fprintf(os.Stderr, "done: pass %d fail %d unknown %d\n", pass, fail, unk)
}

// probeCex replays stored opponent move sequences against st (illegal stored
// moves fall back to the lowest empty cell) and returns a concrete line whose
// exact switch-ply value is below target, if any.
func probeCex(st Strategy, seat int8, tail, target int, cex [][]int8) ([]int8, int, bool) {
	for i := len(cex) - 1; i >= 0; i-- {
		opp := cex[i]
		b := NewBoard()
		k := 0
		for !b.Over() {
			next := int(b.Ply)
			if b.Mover() != seat {
				next++
			}
			if next >= Plies-tail {
				break
			}
			if b.Mover() == seat {
				b.Play(st.Choose(&b))
				continue
			}
			c := int8(-1)
			if k < len(opp) && b.Empty&(1<<opp[k]) != 0 {
				c = opp[k]
			} else {
				c = int8(trailing(b.Empty))
			}
			k++
			b.Play(c)
		}
		v := int(seat) * FastValue(&b)
		if v < target {
			return append([]int8(nil), b.Hist[:b.Ply]...), v, true
		}
	}
	return nil, 0, false
}
