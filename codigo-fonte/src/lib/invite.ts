// Invite codes of shared workspaces: what people type, paste or open as a link. The server checks the code itself.

const APP_URL = 'https://app.getsyncro.workers.dev'
export const INVITE_LENGTH = 10
export const MEMBERS_MAX = 8

/** The code in a typed code or a pasted link, without spaces and dashes; null when it can't be one. */
export function parseInvite(text: string): string | null {
  const code = (text.match(/convite=([^&\s]*)/i)?.[1] ?? text).toUpperCase().replace(/[^0-9A-Z]/g, '')
  return code.length === INVITE_LENGTH ? code : null
}

/** "ABCDE-FGHJK", easier to read out and to type. */
export const formatInvite = (code: string) => `${code.slice(0, 5)}-${code.slice(5)}`

/** After the `#`, so the code never reaches the web server or its logs. */
export const inviteLink = (code: string) => `${APP_URL}/#convite=${code}`
