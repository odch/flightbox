'use strict'

/**
 * PPR Notifier Port
 *
 * Interface for sending PPR-related notifications.
 * Implementations: emailNotifier (current), push/SMS (future).
 *
 * @typedef {Object} PprNotifier
 * @property {function(Object, string): Promise<void>} notifyRequestSubmitted
 *   Notify admin that a new PPR request was submitted.
 *   Args: (pprRequest, adminEmail)
 * @property {function(Object, string, (string|null)=): Promise<void>} notifyRequestReceived
 *   Confirm to the pilot that their pending request was received, with the
 *   link to its status and the aerodrome's information for such requests.
 *   Args: (pprRequest, statusToken, receiptInfo) — the token of the link
 *   (only its hash is stored with the request); receiptInfo, the text set
 *   in the PPR settings, or null.
 * @property {function(Object, string): Promise<void>} notifyRequestReviewed
 *   Notify pilot that their PPR request was approved or rejected (by an
 *   admin or automatically) or that an approval was revoked, with the link
 *   to its status.
 *   Args: (pprRequest, statusToken) — the request must include status,
 *   email, and review metadata.
 */

module.exports = {}
