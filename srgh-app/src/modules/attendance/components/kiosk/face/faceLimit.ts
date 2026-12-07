/**
 * Faces the detector looks for. Two, so the kiosk can tell who is in front
 * and enrollment can refuse a frame with somebody else in it. Shared by the
 * page and the face worker (SGRH-130), which must build the same detector.
 */
export const FACE_LIMIT = 2
