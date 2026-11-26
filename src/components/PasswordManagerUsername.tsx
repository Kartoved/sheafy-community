import { useState } from 'react';
import { passwordManagerLabel } from '../crypto/passwordPolicy';

/**
 * Hidden username for the seed-password forms. Password managers file a
 * password under a username; without one they save it unnamed or not at all,
 * and the "browser remembers a long password" fallback never happens.
 */
export default function PasswordManagerUsername() {
  const [label] = useState(passwordManagerLabel);
  return <input type="text" name="username" autoComplete="username" value={label} readOnly hidden />;
}
