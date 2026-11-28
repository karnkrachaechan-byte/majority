import { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      // The agent API is public on purpose (see /agents); every other API route is private
      { userAgent: '*', allow: ['/', '/api/agents/'], disallow: ['/api/', '/dashboard'] },
    ],
    sitemap: 'https://www.majority.asia/sitemap.xml',
  }
}
