/** @type {import('next').NextConfig} */
const API_URL = process.env.API_URL || 'http://localhost:4000';
module.exports = {
  reactStrictMode: true,
  output: 'standalone',
  async rewrites() {
    // Same-origin API proxy: the session cookie stays first-party on phones.
    return [{ source: '/api/:path*', destination: `${API_URL}/:path*` }];
  },
  async headers() {
    return [
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache' }, { key: 'Service-Worker-Allowed', value: '/' }] },
    ];
  },
};
