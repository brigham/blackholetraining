package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strconv"
	"strings"
)

func runMore(cmd string, args []string) bool {
	switch cmd {
	case "verify":
		cmdVerify(args)
	case "match":
		cmdMatch(args)
	case "blame":
		cmdBlame(args)
	case "labelblame":
		cmdLabelBlame(args)
	case "evalset":
		cmdEvalSet(args)
	case "sweep":
		cmdSweep(args)
	case "choose":
		cmdChoose(args)
	default:
		return false
	}
	return true
}

func moreStrategies(name string) Strategy {
	var L int
	var e string
	if n, _ := fmt.Sscanf(name, "search:%d:%s", &L, &e); n == 2 {
		return SearchStrat{L: L, E: evalByName(e)}
	}
	if s, ok := parsePhaseBot(name); ok {
		return s
	}
	if s, ok := parseRuleBot(name); ok {
		return s
	}
	if s, ok := parseFieldGuideBot(name); ok {
		return s
	}
	if s, ok := parseHandBot(name); ok {
		return s
	}
	var pct int
	if n, _ := fmt.Sscanf(name, "noisy:%d", &pct); n == 1 {
		return NoisyStrat{Pct: pct}
	}
	switch name {
	case "random":
		return RandomStrat{}
	case "perfect":
		return PerfectStrat{}
	case "nightmare":
		return NightmareStrat{}
	}
	return nil
}

func evalByName(n string) Eval {
	switch n {
	case "locked":
		return lockedEval{}
	}
	if e := moreEvals(n); e != nil {
		return e
	}
	panic("unknown eval " + n)
}
func moreKnown() []string {
	return []string{"phase[:switch=N,switch1=N,switch2=N,expose=N,tail=N,book=0|1]", "rule[:options]", "field[:fire=N,tail=N]", "hand[:p1=KEYS,p2=KEYS,corner=N,tail=N,read=N,beam=N]",
		"random", "perfect", "nightmare", "noisy:PCT"}
}

func parseInts(s string) []int {
	var r []int
	for _, f := range strings.Split(s, ",") {
		if f == "" {
			continue
		}
		n, err := strconv.Atoi(f)
		if err != nil {
			panic(err)
		}
		r = append(r, n)
	}
	return r
}

// verify -strat X -seat 1,2 -tail 0,2,4 [-floor N]
func cmdVerify(args []string) {
	fs := flag.NewFlagSet("verify", flag.ExitOnError)
	strat := fs.String("strat", "degree", "strategy name")
	seats := fs.String("seat", "1,2", "seats to test (1=P1, 2=P2)")
	tails := fs.String("tail", "8", "exact-tail depths (comma list)")
	floor := fs.Int("floor", -Inf, "fail-fast floor (own-perspective): stop once worst <= floor")
	fs.Parse(args)
	loadBook()
	s := strategyByName(*strat)
	enc := json.NewEncoder(os.Stdout)
	for _, seat := range parseInts(*seats) {
		sg := int8(1)
		if seat == 2 {
			sg = -1
		}
		for _, t := range parseInts(*tails) {
			r := Verify(s, sg, t, *floor)
			out := map[string]any{"strat": s.Name(), "seat": seat, "tail": t, "worst": r.Worst,
				"exact": r.Worst > *floor, "witness": r.Witness, "decisions": r.Decisions,
				"leaves": r.Leaves, "sec": fmt.Sprintf("%.1f", r.Seconds)}
			enc.Encode(out)
		}
	}
}
