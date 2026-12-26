import type { KovaApi } from '../shared/types'

declare global {
  interface Window {
    kova: KovaApi
  }
}
