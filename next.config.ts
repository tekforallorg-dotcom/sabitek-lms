import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Required for pdf-parse to work in API routes
  serverExternalPackages: ['pdf-parse', 'pdfjs-dist'],

  // Read while the site runs (adaptive/ai/prompt.server.ts), so they have to go along.
  outputFileTracingIncludes: { '/api/page-wish': ['./adaptive/ai/instructions/*.md'] },

  // next/image: allow Supabase Storage (course covers, logos, avatars) plus
  // the common OAuth avatar hosts so provider avatars keep loading.
  images: {
    // Images are loaded as stored, through lib/image-loader.ts, not through
    // Vercel's image resizer (its monthly allowance ran out and covers broke).
    // The loader keeps the allowed-hosts check below; keep the two in step.
    loader: 'custom',
    loaderFile: './lib/image-loader.ts',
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