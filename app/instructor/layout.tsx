import InstructorGuard from '@/components/auth/InstructorGuard'

export default function InstructorLayout({ children }: { children: React.ReactNode }) {
  return <InstructorGuard>{children}</InstructorGuard>
}
