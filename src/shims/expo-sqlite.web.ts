// Web/Electron stub: src/db/database.ts uses EasyRead-Data/library.json on web/desktop,
// so expo-sqlite's wa-sqlite.wasm worker is never needed in the web bundle.
export async function openDatabaseAsync() {
  throw new Error('expo-sqlite is not used on web');
}
