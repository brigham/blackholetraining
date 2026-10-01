package main

import (
	"fmt"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"time"
)

// Strategy picks a move for the side to move. It must be deterministic and
// may look at b (including b.Hist) but must not mutate it on return.
type Strategy interface {
	Choose(b *Board) int8
	Name() string
}

// VerifyResult: exact worst case over ALL opponent replies (own-perspective
// margin: +1 means the strategy's side wins by 1), with a witness line.
type VerifyResult struct {
	Seat      int // +1 = strategy plays P1, -1 = P2
	Tail      int // exact lookahead depth: own moves at ply >= 20-Tail are exact
	Worst     int
	Witness   []int8
	Decisions uint64 // rule decisions made (own nodes before the tail)
	Leaves    uint64 // positions handed to the exact tail (or terminals)
	Seconds   float64
	Aborted   bool // deadline hit before the proof completed (Worst is only an upper bound)
}

// verifyDeadline, if non-zero, makes Verify give up (Aborted) once passed.
var verifyDeadline time.Time

type verifier struct {
	seat  int8
	tail  int
	strat Strategy
	floor int // stop as soon as worst <= floor (fail-fast); -Inf for exact
	best  atomic.Int64
	mu    sync.Mutex
	wit   []int8
	dec   atomic.Uint64
	leaf  atomic.Uint64
	abort atomic.Bool
}

// inTail: every remaining own move is inside the exact tail, so the worst
// case from here is simply the minimax value of b.
func (v *verifier) inTail(b *Board) bool {
	next := int(b.Ply)
	if b.Mover() != v.seat {
		next++
	}
	return next >= Plies-v.tail
}

// u converts P1-positive to own-perspective.
func (v *verifier) u(x int) int { return int(v.seat) * x }

// worst returns the own-perspective worst-case value, fail-soft w.r.t. (lo,hi):
// if the true value is >= hi, some value >= hi is returned.
func (v *verifier) worst(b *Board, lo, hi int, pv *[Plies]int8, dec, leaf *uint64) int {
	if b.Over() {
		*leaf++
		return v.u(int(b.Score))
	}
	if v.inTail(b) {
		*leaf++
		if v.abort.Load() {
			return Inf // give up: fail high, never reported as a worst line
		}
		if v.seat > 0 {
			if hi < Inf {
				if r := FastSolve(b, hi-1, hi); r >= hi {
					return r
				}
			}
			return FastSolve(b, lo, hi)
		}
		if hi < Inf {
			if r := -FastSolve(b, -hi, -hi+1); r >= hi {
				return r
			}
		}
		return -FastSolve(b, -hi, -lo)
	}
	if b.Mover() == v.seat {
		*dec++
		c := v.strat.Choose(b)
		if b.Empty&(1<<c) == 0 {
			panic(fmt.Sprintf("%s chose illegal move %d at %v", v.strat.Name(), c, b.Hist[:b.Ply]))
		}
		b.Play(c)
		r := v.worst(b, lo, hi, pv, dec, leaf)
		b.Undo()
		return r
	}
	// opponent node: minimise own-perspective value
	if g := int(v.best.Load()); g < hi {
		hi = g // global bound: nothing above the current global worst matters
	}
	best := Inf
	var sub [Plies]int8
	for m := b.Empty; m != 0; m &= m - 1 {
		c := int8(trailing(m))
		b.Play(c)
		r := v.worst(b, lo, hi, &sub, dec, leaf)
		b.Undo()
		if r < best {
			best = r
			*pv = sub
			pv[b.Ply] = c
			if r < hi {
				hi = r
			}
			if best <= lo {
				break
			}
		}
	}
	return best
}

// Verify computes the exact worst case of strat playing `seat` with an exact
// tail of `tail` plies. If floor > -Inf, it stops early once some line reaches
// a value <= floor (the reported Worst is then only an upper bound <= floor).
func Verify(strat Strategy, seat int8, tail int, floor int) VerifyResult {
	t0 := time.Now()
	v := &verifier{seat: seat, tail: tail, strat: strat, floor: floor}
	v.best.Store(Inf)
	// Expand the tree to split depth, following the strategy at own nodes.
	split := 4
	if Plies-tail < split {
		split = Plies - tail
	}
	var tasks []Board
	var expand func(b *Board)
	expand = func(b *Board) {
		if int(b.Ply) >= split || b.Over() || v.inTail(b) {
			tasks = append(tasks, *b)
			return
		}
		if b.Mover() == seat {
			c := strat.Choose(b)
			b.Play(c)
			expand(b)
			b.Undo()
			return
		}
		for _, c := range b.Moves(nil) {
			b.Play(c)
			expand(b)
			b.Undo()
		}
	}
	root := NewBoard()
	expand(&root)
	jobs := make(chan int)
	var wg sync.WaitGroup
	stop := make(chan struct{})
	defer close(stop)
	if !verifyDeadline.IsZero() {
		go func() {
			select {
			case <-time.After(time.Until(verifyDeadline)):
				v.abort.Store(true)
			case <-stop:
			}
		}()
	}
	var done atomic.Int64
	var aborted atomic.Bool
	for w := 0; w < runtime.NumCPU(); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				b := tasks[i]
				if int(v.best.Load()) <= floor {
					continue
				}
				if !verifyDeadline.IsZero() && time.Now().After(verifyDeadline) {
					aborted.Store(true)
					continue
				}
				var pv [Plies]int8
				var dec, leaf uint64
				r := v.worst(&b, floor, int(v.best.Load()), &pv, &dec, &leaf)
				v.dec.Add(dec)
				v.leaf.Add(leaf)
				v.mu.Lock()
				if int64(r) < v.best.Load() {
					v.best.Store(int64(r))
					line := append([]int8(nil), b.Hist[:b.Ply]...)
					// pv holds opponent moves by ply; replay to fill own moves.
					wb := b
					for !wb.Over() && !v.inTail(&wb) {
						var c int8
						if wb.Mover() == seat {
							c = strat.Choose(&wb)
						} else {
							c = pv[wb.Ply]
						}
						wb.Play(c)
						line = append(line, c)
					}
					v.wit = line
				}
				v.mu.Unlock()
				if n := done.Add(1); n%2000 == 0 && os.Getenv("QUIET") == "" {
					fmt.Fprintf(os.Stderr, "  %s seat=%d tail=%d: %d/%d tasks, worst so far %d\n",
						strat.Name(), seat, tail, n, len(tasks), v.best.Load())
				}
			}
		}()
	}
	for i := range tasks {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	return VerifyResult{Seat: int(seat), Tail: tail, Worst: int(v.best.Load()), Witness: v.wit,
		Decisions: v.dec.Load(), Leaves: v.leaf.Load(), Seconds: time.Since(t0).Seconds(),
		Aborted: (aborted.Load() || v.abort.Load()) && int(v.best.Load()) > floor}
}
