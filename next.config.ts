import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Required for pdf-parse to work in API routes
  serverExternalPackages: ['pdf-parse', 'pdfjs-dist'],

  // next/image: allow Supabase Storage (course covers, logos, avatars) plus
  // the common OAuth avatar hosts so provider avatars keep loading.
  images: {
    // Images are served as stored, not through Vercel's image resizer. The
    // resizer has a monthly allowance on this plan; once it was used up it
    // answered 402 and course covers on the catalogue and course pages showed
    // as broken (seen on production on 2026-12-17). An image that always
    // loads beats a smaller one that sometimes does not. To turn resizing
    // back on, remove this line after moving to a plan with enough allowance.
    unoptimized: true,
    remotePatterns: [
      { protocol: 'https', hostname: 'jlylhwytecmhpaekffws.supabase.co', pathname: '/storage/v1/object/**' },
      { protocol: 'https', hostname: 'lh3.googleusercontent.com' },
      { protocol: 'https', hostname: 'avatars.githubusercontent.com' },
    ],
  },

  // Features that were removed. Old links and bookmarks land somewhere useful
  // instead of a 404.
  async redirects() {
    return [
      { source: '/sabiwrite', destination: '/dashboard', permanent: false },
      { source: '/sabiwrite/:path*', destination: '/dashboard', permanent: false },
      { source: '/sabitools', destination: '/dashboard', permanent: false },
    ]
  },

  // Turbopack config (Next.js 16 defaults to Turbopack)
  turbopack: {},
  // Webpack config for PDF.js worker support
  webpack: (config) => {
    config.resolve.alias.canvas = false
    config.resolve.alias.encoding = false

    config.module.rules.push({
      test: /pdf\.worker\.(min\.)?mjs$/,
      type: 'asset/resource',
      generator: {
        filename: 'static/worker/[hash][ext][query]',
      },
    })

    return config
  },
}

export default nextConfig