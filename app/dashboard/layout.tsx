import HomeHeadStart from '@/adaptive/head-start'
import RouteGuard from '@/components/auth/RouteGuard'

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <HomeHeadStart />
      <RouteGuard require="learner">{children}</RouteGuard>
    </>
  )
}
