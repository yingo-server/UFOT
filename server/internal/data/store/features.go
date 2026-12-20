package store

// PinRow is one conv_message_pins row (930 op11 listPins).
type PinRow struct {
	MsgID    int64
	PinnedBy int64
	PinnedAt int64
}
