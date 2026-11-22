// Vite's `?url` imports (a file's address once built), for the tests' type check: the app's own
// check (Nuxt) knows them.
declare module '*?url' {
  const url: string
  export default url
}
