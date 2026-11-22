// Backups for other packages: the standalone app's Keychain, and the CLI's offline extract
// (`tandem backup extract`, which reads a downloaded backup without the app).
export { keychainStore, type SecretStore } from './secrets.ts'
export { decodeRecoveryKey, decrypt } from './crypto.ts'
export { extractArchive } from './archive.ts'
