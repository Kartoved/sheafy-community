/**
 * Build-time feature switches.
 *
 * A flag here means "the code exists and is tested, but the feature is not
 * offered yet". Flip it to `true` to bring the feature back — nothing is
 * deleted, and the tests keep running either way.
 */

/**
 * Shared feeds: sharing a feed, invite links, importing someone else's feed.
 *
 * Off because collaboration is future work, and it is the app's entire
 * multi-party attack surface — every path where content is authored by
 * someone other than the person reading it. Those paths are hardened (see
 * THREAT_MODEL.md appendix A), but hardening a feature nobody uses yet is
 * strictly worse than not offering it: the surface is simply absent while
 * this is false.
 *
 * Turning it on also re-opens the known gaps listed in appendix B — roles are
 * not cryptographically enforced, access cannot be revoked, and an invite's
 * note snapshot is not covered by its signature. Those want fixing before the
 * feature ships, not after.
 */
export const SHARING_ENABLED = false;

/**
 * Creating new attachments: the toolbar button, drag-and-drop, and pasting a
 * file (a screenshot, most often) into the editor.
 *
 * Off until file sync ships. Until then a new attachment is two quiet problems:
 * the file is written to OPFS unencrypted while every note beside it is
 * encrypted, and it never leaves the device — sync carries the note's
 * `attachment://` reference but not the bytes, so the same note shows a broken
 * attachment everywhere else.
 *
 * The button alone used to be hidden with `display: none`, which did nothing
 * about paste or drop — and pasting a screenshot is the common way in, so the
 * feature was effectively still on.
 *
 * Reading is deliberately NOT gated: attachments already saved keep rendering,
 * so turning this off never hides something a user already has.
 */
export const ATTACHMENTS_ENABLED = false;

/**
 * AI chat over the active feed (src/ai/): the user's own OpenRouter key, any
 * model, one feed at a time; it reads, and proposes notes the user creates.
 * See THREAT_MODEL.md → S10.
 *
 * Released in 0.16.0. Turning it off hides the tab, the drawer, the hotkey and
 * the settings section; keys and per-feed connections stay in user_settings.
 * Nothing is sent anywhere until the user adds a key AND connects a feed.
 */
export const AI_CHAT_ENABLED = true;
