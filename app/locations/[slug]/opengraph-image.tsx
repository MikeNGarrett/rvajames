import { ImageResponse } from 'next/og';
import { getLocationNameBySlug } from '@/lib/queries/location';

export const alt = 'RVA James — James River conditions';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

interface Props {
  params: Promise<{ slug: string }>;
}

export default async function Image({ params }: Props) {
  const { slug } = await params;
  // Fetch from DB so new locations (migration 0017+) get proper OG titles.
  // SEC-8: an unknown, unpublished, or non-slug value gets a plain 404 —
  // never a render. Falling back to the raw slug let anyone put arbitrary
  // text on an official RVA James card served from rvajames.org, and every
  // unique junk slug cost a fresh, uncacheable image render.
  const name = await getLocationNameBySlug(slug);
  if (!name) return new Response('Not found', { status: 404 });

  return new ImageResponse(
    (
      <div
        style={{
          background: '#264677',
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          justifyContent: 'flex-end',
          padding: '60px',
        }}
      >
        <div
          style={{
            fontSize: 24,
            color: '#7fb1e5',
            marginBottom: 16,
            fontWeight: 600,
            letterSpacing: '0.1em',
            textTransform: 'uppercase',
          }}
        >
          RVA James · James River
        </div>
        <div
          style={{
            fontSize: 72,
            fontWeight: 800,
            color: '#ffffff',
            lineHeight: 1.1,
            marginBottom: 24,
          }}
        >
          {name}
        </div>
        <div
          style={{
            fontSize: 28,
            color: '#a8dd83',
            fontWeight: 600,
          }}
        >
          Current conditions for Richmond families
        </div>
      </div>
    ),
    { ...size },
  );
}
