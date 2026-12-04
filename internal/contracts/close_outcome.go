package contracts

// ValidCloseOutcome reports whether v is a valid stored or unset close outcome.
func ValidCloseOutcome(v CloseOutcome) bool {
	switch v {
	case CloseOutcomeUnset, CloseOutcomeTakeProfit, CloseOutcomeTrailProfit, CloseOutcomeTrailLoss, CloseOutcomeStopLoss, CloseOutcomeBreakeven:
		return true
	default:
		return false
	}
}

// ClassifyCloseOutcome is the single source of truth for win/loss/breakeven classification:
//   - TAKE_PROFIT / TRAIL_PROFIT -> +1 (Win / 盈利)
//   - STOP_LOSS / TRAIL_LOSS     -> -1 (Loss / 止损)
//   - BREAKEVEN                  ->  0 (BreakEven / 推保，不计入胜率分母)
//   - "" (unset)                 -> sign of valueSign (+1, -1, or 0)
func ClassifyCloseOutcome(v CloseOutcome, valueSign int) int {
	switch v {
	case CloseOutcomeTakeProfit, CloseOutcomeTrailProfit:
		return 1
	case CloseOutcomeStopLoss, CloseOutcomeTrailLoss:
		return -1
	case CloseOutcomeBreakeven:
		return 0
	default:
		switch {
		case valueSign > 0:
			return 1
		case valueSign < 0:
			return -1
		default:
			return 0
		}
	}
}
