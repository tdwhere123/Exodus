/** Finish a UI operation even when it returns early, throws before awaiting, or rejects.
 * Keep try/finally outside the React component so its containing view remains compilable.
 */
export async function withUiCleanup<A>(perform: () => Promise<A>, cleanup: () => void): Promise<A> {
  try {
    return await perform();
  } finally {
    cleanup();
  }
}
