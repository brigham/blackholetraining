package main

import (
	"fmt"
	"strings"
)

// ---- trivial baselines ----

type firstEmpty struct{}

func (firstEmpty) Name() string          { return "first" }
func (firstEmpty) Choose(b *Board) int8 { return int8(trailing(b.Empty)) }

// maxDegree: most-connected empty cell, ties lowest index.
type maxDegree struct{}

func (maxDegree) Name() string { return "degree" }
func (maxDegree) Choose(b *Board) int8 {
	best, bc := int8(-1), int8(-1)
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		if deg[c] > best {
			best, bc = deg[c], c
		}
	}
	return bc
}

// prioList: play the first empty cell of a fixed list.
type prioList struct {
	name string
	l    []int8
}

func (p prioList) Name() string { return p.name }
func (p prioList) Choose(b *Board) int8 {
	for _, c := range p.l {
		if b.Empty&(1<<c) != 0 {
			return c
		}
	}
	return int8(trailing(b.Empty))
}

func parsePrio(name string) Strategy {
	var l []int8
	for _, n := range parseInts(strings.TrimPrefix(name, "prio:")) {
		l = append(l, int8(n))
	}
	return prioList{name, l}
}

func strategyByName(name string) Strategy {
	if strings.HasPrefix(name, "lex:") {
		return parseLex(strings.TrimPrefix(name, "lex:"))
	}
	if strings.HasPrefix(name, "prio:") {
		return parsePrio(name)
	}
	switch {
	case name == "first":
		return firstEmpty{}
	case name == "degree":
		return maxDegree{}
	}
	if s := moreStrategies(name); s != nil {
		return s
	}
	panic(fmt.Sprintf("unknown strategy %q (known: %s)", name, strings.Join(knownStrategies(), ", ")))
}

func knownStrategies() []string { return append([]string{"first", "degree"}, moreKnown()...) }
