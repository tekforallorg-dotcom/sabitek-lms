import { SabiPageLoader } from '@/components/ui/SabiLoader'

/**
 * Shown the moment a link is clicked, while the next page is on its way.
 * Without this file a click did nothing visible until the server answered.
 */
export default function Loading() {
  return <SabiPageLoader text="Loading..." />
}
