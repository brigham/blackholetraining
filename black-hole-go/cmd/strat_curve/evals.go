package main

// potEval: mean over empty cells e of the margin if e were the hole now
// (−Σ signed neighbour values), P1-positive, ×10. With w>0 the locked score
// is added with weight w.
type potEval struct{ wLocked int }

func (p potEval) Name() string {
	if p.wLocked == 0 {
		return "pot"
	}
	return "pot+locked"
}

func (p potEval) Eval(b *Board) int {
	t, n := 0, 0
	for m := b.Empty; m != 0; m &= m - 1 {
		e := trailing(m)
		for _, x := range nbr[e] {
			t -= int(b.Cell[x])
		}
		n++
	}
	return 10*t/n + p.wLocked*10*int(b.Score)
}

func moreEvals(n string) Eval {
	switch n {
	case "pot":
		return potEval{}
	case "potlocked":
		return potEval{1}
	}
	return nil
}
