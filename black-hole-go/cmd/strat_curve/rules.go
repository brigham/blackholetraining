package main

import (
	"fmt"
	"strings"
)

// A small rule language: a strategy is an ordered list of keys; candidate
// moves are compared lexicographically by the keys (each maximised), and
// remaining ties go to the lowest cell index. Every key is a one-sentence,
// symmetry-invariant property of the move, from the mover's perspective.

type moveFeat func(b *Board, c int8, s int8) int

type ruleKey struct {
	name string
	desc string
	f    moveFeat
}

func ownVal(b *Board, n int8, s int8) int {
	v := int(b.Cell[n]) * int(s)
	return v
}

var ruleKeys = []ruleKey{
	{"rim", "play on the rim (edge or corner)", func(b *Board, c int8, s int8) int { return b2i(deg[c] < 6) }},
	{"corner", "play a corner", func(b *Board, c int8, s int8) int { return b2i(deg[c] == 2) }},
	{"edge", "play an edge (non-corner) cell", func(b *Board, c int8, s int8) int { return b2i(deg[c] == 4) }},
	{"interior", "play an interior cell", func(b *Board, c int8, s int8) int { return b2i(deg[c] == 6) }},
	{"adjOpp", "touch many opponent pieces", func(b *Board, c int8, s int8) int {
		n := 0
		for _, x := range nbr[c] {
			if ownVal(b, x, s) < 0 {
				n++
			}
		}
		return n
	}},
	{"adjOwn", "touch many own pieces", func(b *Board, c int8, s int8) int {
		n := 0
		for _, x := range nbr[c] {
			if ownVal(b, x, s) > 0 {
				n++
			}
		}
		return n
	}},
	{"isolated", "touch no pieces at all", func(b *Board, c int8, s int8) int {
		for _, x := range nbr[c] {
			if b.Cell[x] != 0 {
				return 0
			}
		}
		return 1
	}},
	{"openNbrs", "keep many empty neighbours around the new piece", func(b *Board, c int8, s int8) int { return int(b.Open[c]) }},
	{"sealOwn", "make own pieces safe (sum of values sealed)", func(b *Board, c int8, s int8) int {
		t := 0
		for _, x := range nbr[c] {
			if b.Open[x] == 1 && ownVal(b, x, s) > 0 {
				t += ownVal(b, x, s)
			}
		}
		if b.Open[c] == 0 {
			t += int(b.Ply/2 + 1)
		}
		return t
	}},
	{"noSealOpp", "avoid making opponent pieces safe (minus value sealed)", func(b *Board, c int8, s int8) int {
		t := 0
		for _, x := range nbr[c] {
			if b.Open[x] == 1 && ownVal(b, x, s) < 0 {
				t += ownVal(b, x, s)
			}
		}
		return t
	}},
	{"nearOppMax", "touch the opponent's largest unsafe piece", func(b *Board, c int8, s int8) int {
		best, bc := 0, int8(-1)
		for i := int8(0); i < Cells; i++ {
			if v := -ownVal(b, i, s); v > best && b.Open[i] > 0 {
				best, bc = v, i
			}
		}
		if bc >= 0 && nbMask[c]&(1<<bc) != 0 {
			return 1
		}
		return 0
	}},
	{"awayOwnMax", "don't touch my own largest unsafe piece", func(b *Board, c int8, s int8) int {
		best, bc := 0, int8(-1)
		for i := int8(0); i < Cells; i++ {
			if v := ownVal(b, i, s); v > best && b.Open[i] > 0 {
				best, bc = v, i
			}
		}
		if bc >= 0 && nbMask[c]&(1<<bc) != 0 {
			return 0
		}
		return 1
	}},
	{"nearLast", "touch the opponent's last piece", func(b *Board, c int8, s int8) int {
		if b.Ply == 0 {
			return 0
		}
		return b2i(nbMask[c]&(1<<b.Hist[b.Ply-1]) != 0)
	}},
	{"holePot", "maximise mean hole potential after the move", func(b *Board, c int8, s int8) int {
		b.Play(c)
		t, n := 0, 0
		for m := b.Empty; m != 0; m &= m - 1 {
			e := trailing(m)
			for _, x := range nbr[e] {
				t -= int(b.Cell[x]) * int(s)
			}
			n++
		}
		b.Undo()
		if n == 0 {
			return 0
		}
		return 10 * t / n
	}},
}

func b2i(x bool) int {
	if x {
		return 1
	}
	return 0
}

func keyByName(n string) (ruleKey, int) {
	sign := 1
	if strings.HasPrefix(n, "-") {
		sign, n = -1, n[1:]
	}
	for _, k := range ruleKeys {
		if k.name == n {
			return k, sign
		}
	}
	panic("unknown rule key " + n)
}

type lexRule struct {
	keys  []ruleKey
	signs []int
	open  int8 // forced opening cell (P1's first move), -1 = none
}

func parseLex(spec string) lexRule {
	r := lexRule{open: -1}
	for _, n := range strings.Split(spec, "+") {
		if n == "" {
			continue
		}
		if strings.HasPrefix(n, "open") {
			var o int
			fmt.Sscanf(n, "open%d", &o)
			r.open = int8(o)
			continue
		}
		k, s := keyByName(n)
		r.keys = append(r.keys, k)
		r.signs = append(r.signs, s)
	}
	return r
}

func (r lexRule) Name() string {
	var p []string
	for i, k := range r.keys {
		if r.signs[i] < 0 {
			p = append(p, "-"+k.name)
		} else {
			p = append(p, k.name)
		}
	}
	if r.open >= 0 {
		p = append([]string{fmt.Sprintf("open%d", r.open)}, p...)
	}
	return "lex:" + strings.Join(p, "+")
}

func (r lexRule) Choose(b *Board) int8 {
	if b.Ply == 0 && r.open >= 0 {
		return r.open
	}
	s := b.Mover()
	var best [8]int
	bc := int8(-1)
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		var cur [8]int
		for i, k := range r.keys {
			cur[i] = r.signs[i] * k.f(b, c, s)
		}
		if bc < 0 || lexGreater(cur[:len(r.keys)], best[:len(r.keys)]) {
			best, bc = cur, c
		}
	}
	return bc
}

func lexGreater(a, b []int) bool {
	for i := range a {
		if a[i] != b[i] {
			return a[i] > b[i]
		}
	}
	return false
}

func describeLex(r lexRule) string {
	var p []string
	for i, k := range r.keys {
		d := k.desc
		if r.signs[i] < 0 {
			d = "NOT(" + d + ")"
		}
		p = append(p, fmt.Sprintf("%d. %s", i+1, d))
	}
	return strings.Join(p, "; ")
}
