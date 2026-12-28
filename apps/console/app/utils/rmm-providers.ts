// Accès à l'API Rust fournis à l'arbre des composants : client typé, jeton, envois et téléchargements de
// fichiers. Fournis une fois pour la coque (plugins/rmm-client.ts) et une fois par écran, liés à la personne
// et à l'organisation affichées à son ouverture (SessionScopeBoundary.vue, #290).
import { createRmmApiClient } from '@rmm/api-client'
import type { InjectionKey } from 'vue'

import { createReleaseDownloader, RELEASE_DOWNLOADER_KEY } from './agent-download'
import { createReleasePublisher, RELEASE_PUBLISHER_KEY } from './agent-updates'
import { createPackageUploader, PACKAGE_UPLOADER_KEY } from './package-upload'
import { RMM_CLIENT_KEY, RMM_TOKEN_KEY } from './rmm-client'
import { abortableRead } from './session-scope'

export interface RmmProviderOptions {
  /** Base `…/api/v1`. */
  baseUrl: string
  getToken: () => Promise<string>
  onUnauthorized: () => void
  /** Signal qui coupe les lectures en cours quand l'écran change de personne ou d'organisation. */
  signal: () => AbortSignal
}

export function provideRmmApi(provideAny: (key: InjectionKey<unknown>, value: unknown) => void, options: RmmProviderOptions): void {
  const provide = <T>(key: InjectionKey<T>, value: T) => provideAny(key, value)
  const { baseUrl, getToken, onUnauthorized, signal } = options
  provide(RMM_TOKEN_KEY, getToken)
  provide(RMM_CLIENT_KEY, createRmmApiClient({ baseUrl, getToken, onUnauthorized, fetch: (request) => fetch(abortableRead(request, signal())) }))
  // Dépôt d'un fichier de paquet en flux brut, avec progression (utils/package-upload.ts).
  provide(PACKAGE_UPLOADER_KEY, createPackageUploader({ baseUrl, getToken, onUnauthorized }))
  // Publication d'une version d'agent (administrateur de l'instance), même envoi en flux brut.
  provide(RELEASE_PUBLISHER_KEY, createReleasePublisher({ baseUrl, getToken, onUnauthorized }))
  // Téléchargement d'un installeur de l'agent, empreinte vérifiée avant l'enregistrement (ADR 0015).
  provide(RELEASE_DOWNLOADER_KEY, createReleaseDownloader({ baseUrl, getToken, onUnauthorized, fetch: (input, init) => fetch(input, { ...init, signal: signal() }) }))
}
