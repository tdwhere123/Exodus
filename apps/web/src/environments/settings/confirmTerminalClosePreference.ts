/**
 * Lets Space chrome read "confirm before closing active terminals" without
 * statically importing the client settings store. The standalone gallery
 * mounts SpaceWorkspace and fails if that store loads.
 *
 * Until the settings module registers its reader, the contract default is true.
 */
let readConfirmTerminalClose: (() => boolean) | null = null;

export function registerConfirmTerminalCloseReader(read: () => boolean): void {
  readConfirmTerminalClose = read;
}

export function readConfirmTerminalCloseSetting(): boolean {
  return readConfirmTerminalClose ? readConfirmTerminalClose() : true;
}
