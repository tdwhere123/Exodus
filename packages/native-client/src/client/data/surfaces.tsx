import { createContext, useContext, type ReactNode } from 'react'
import type { ExodusHostPort, ImportSurfacePort, MemorySurfacePort, ModelConnectionsSurfacePort } from '@exodus/protocol'

export type ClientSurfaces = {
  readonly mode: 'live' | 'mock'
  readonly hostPort: ExodusHostPort
  readonly importPort: ImportSurfacePort
  readonly memoryPort: MemorySurfacePort
  readonly modelConnectionsPort?: ModelConnectionsSurfacePort
}

const SurfacesContext = createContext<ClientSurfaces | null>(null)

export function SurfacesProvider({
  surfaces,
  children,
}: {
  readonly surfaces: ClientSurfaces
  readonly children: ReactNode
}) {
  return <SurfacesContext.Provider value={surfaces}>{children}</SurfacesContext.Provider>
}

export function useSurfaces(): ClientSurfaces {
  const value = useContext(SurfacesContext)
  if (value === null) {
    throw new Error('useSurfaces must be used within SurfacesProvider')
  }
  return value
}
