import HomeHeadStart from '@/adaptive/head-start'
import RouteGuard from '@/components/auth/RouteGuard'

export default function InstitutionLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <HomeHeadStart />
      <RouteGuard require="institution">{children}</RouteGuard>
    </>
  )
}
