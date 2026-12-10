package authsvc

// device.go: device-id ownership binding.
//
// device_id is supplied by the client (register / password / OTP / guest) and
// is carried in the access token as the `did` claim. The row in
// identity_devices is an ownership record used for audit and future
// per-device trust/revocation, so it must never be re-homed by a later login
// that merely presents the same id (round-7 P1). bindDevice enforces that:
// the first account to claim an id owns it, and any other account gets a
// fresh server-issued id instead.

import "context"

// bindDevice returns a device id that is owned by uid, creating or refreshing
// the identity_devices row. A client-supplied id that already belongs to a
// different account is never re-homed; the server issues a new id instead.
func (s *Service) bindDevice(ctx context.Context, deviceID string, uid int64, platform string) (string, *apiError) {
	if !validDeviceID(deviceID) {
		id, err := issueDeviceID()
		if err != nil {
			s.lg.Error("device id generation failed", "err", err.Error())
			return "", errInternal()
		}
		deviceID = id
	}
	now := s.cfg.Now().Unix()
	owned, err := s.st.upsertDevice(ctx, deviceID, uid, platform, now)
	if err != nil {
		// A device row is audit metadata, not an authentication factor: a
		// store failure must not fail an otherwise valid login. It is logged
		// so the missing row is observable.
		s.lg.Warn("device upsert failed", "err", err.Error())
		return deviceID, nil
	}
	if owned {
		return deviceID, nil
	}
	// The id is already owned by another uid. Keep that account's row intact
	// and give this login its own server-issued id.
	id, ierr := issueDeviceID()
	if ierr != nil {
		s.lg.Error("device id reissue failed", "err", ierr.Error())
		return "", errInternal()
	}
	if _, uerr := s.st.upsertDevice(ctx, id, uid, platform, s.cfg.Now().Unix()); uerr != nil {
		s.lg.Warn("device upsert after reissue failed", "err", uerr.Error())
	}
	s.lg.Warn("client device id owned by another account; issued a fresh one",
		"device", shortToken(deviceID))
	return id, nil
}
