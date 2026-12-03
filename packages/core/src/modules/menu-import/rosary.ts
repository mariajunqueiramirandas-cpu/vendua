import { clean, type ImportOptionGroup, type MenuImportV1 } from './doc.ts';

interface PageEvidence {
  text: string;
  photos: string[];
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Mark}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const materials = [/emborrachad/, /leitos/, /resina/, /madeira/, /perola/, /sextavad/];

/** A component catalog may show several albums for one decision. Keep one central piece and
 *  make each album's model explicit in the option label. Material stays the SKU axis. */
export function refineRosary(
  doc: MenuImportV1,
  pages: PageEvidence[],
  transcription: string,
): MenuImportV1 {
  const pageText = fold(pages.map((p) => p.text).join('\n'));
  if (
    !pageText.includes('ave maria e pai nosso') ||
    !pageText.includes('entremeio') ||
    !pageText.includes('escolha a cor e o estilo das contas')
  )
    return doc;

  const rosaries = doc.categories
    .flatMap((category) => category.products)
    .filter((product) => /\btercos?\b/.test(fold(product.name)));
  const bases = rosaries.filter((product) =>
    materials.some((material) => material.test(fold(product.name))),
  );
  if (bases.length < 2) return doc;

  const albums = pages
    .filter((p) => /entremeio resinado dos santos/i.test(p.text))
    .map((p) =>
      p.text
        .split('\n')
        .flatMap((line) => {
          const candidate = clean(line.replace(/^\s*(?:[-*•]|\s)\s*/, ''));
          return /^\s*[-*•]/.test(line) || /^sant[ao]\s/i.test(line) ? [candidate] : [];
        })
        .slice(0, 100)
        .filter(Boolean),
    );
  const count = albums.reduce((sum, album) => sum + album.length, 0);
  const combineAlbums =
    albums.length > 1 && albums.every((album) => album.length > 0) && count <= 100;
  const center: ImportOptionGroup | undefined = combineAlbums
    ? {
        sharedRef: 'rosary-centrepiece',
        name: 'Entremeio resinado dos santos',
        min: 1,
        max: 1,
        options: albums.flatMap((album, i) =>
          album.map((name) => ({ name: `${name} · Modelo ${i + 1}`, priceDeltaCents: 0 })),
        ),
      }
    : undefined;

  const generalParts = pages.find((p) => fold(p.text).includes('entremeio e crucifixo'));
  const visual = fold(transcription);
  const numberedCrosses =
    generalParts &&
    /\b9 (?:cruzes|crucifixos)\b/.test(visual) &&
    ['prata', 'dourad', 'bronze'].every((word) => visual.includes(word))
      ? ({
          name: 'Crucifixo',
          sharedRef: 'rosary-cross',
          min: 1,
          max: 1,
          options: ['Prata', 'Dourado', 'Ouro velho'].flatMap((finish) =>
            Array.from({ length: 9 }, (_, i) => ({
              name: `Modelo ${i + 1} · ${finish}`,
              priceDeltaCents: 0,
              description: `Posição ${i + 1} na cartela: numerada da esquerda para a direita, de cima para baixo.`,
            })),
          ),
        } satisfies ImportOptionGroup)
      : undefined;
  const crossPhotos =
    generalParts?.photos.slice(fold(generalParts.text).includes('terco infantil') ? 1 : 0) ?? [];
  const modelCrosses = bases
    .flatMap((product) => product.optionGroups)
    .find((group) => /crucifixo/.test(fold(group.name)));
  const crosses: ImportOptionGroup | undefined =
    numberedCrosses ??
    (modelCrosses
      ? { ...modelCrosses, sharedRef: 'rosary-cross' }
      : crossPhotos.length
        ? {
            name: 'Cartela do crucifixo',
            sharedRef: 'rosary-cross',
            min: 1,
            max: 1,
            options: crossPhotos.map((photoRef, i) => ({
              name: `Cartela ${i + 1}`,
              priceDeltaCents: 0,
              photoRef,
              description: 'Confira o modelo pela foto.',
            })),
          }
        : undefined);
  const kids =
    generalParts && /\banjos\b/.test(visual) && /\bcruzes\b/.test(visual)
      ? ['Entremeio infantil', 'Crucifixo infantil'].map((name): ImportOptionGroup => ({
          name,
          min: 1,
          max: 1,
          options: ['Verde', 'Lilás', 'Rosa', 'Azul', 'Creme'].map((color) => ({
            name: color,
            priceDeltaCents: 0,
          })),
        }))
      : [];

  const categories = doc.categories.flatMap((category) => {
    const products = category.products
      .filter((product) => rosaries.includes(product))
      .map((product) => {
        if (!bases.includes(product)) {
          return kids.length && /\binfantil\b/.test(fold(product.name))
            ? {
                ...product,
                optionGroups: kids,
                ...(generalParts?.photos[0] ? { photoRefs: [generalParts.photos[0]] } : {}),
              }
            : product;
        }
        const material = materials.find((pattern) => pattern.test(fold(product.name)));
        const source = material
          ? pages.find((p) => /^micanga/.test(fold(p.text)) && material.test(fold(p.text)))
          : undefined;
        const representative = source?.photos.at(-1);
        const ave = product.optionGroups.find((group) => /\bave maria\b/.test(fold(group.name)));
        const other = product.optionGroups.filter((group) => {
          const label = fold(group.name);
          return (
            group !== ave &&
            !(center && /entremeio.*santos/.test(label)) &&
            !(crosses && /crucifixo/.test(label))
          );
        });
        const pai =
          ave && !other.some((g) => /\bcor .*pai nosso\b/.test(fold(g.name)))
            ? {
                ...ave,
                name: 'Cor do Pai Nosso',
                sharedRef: `rosary-pai:${ave.sharedRef ?? product.name}`,
              }
            : null;
        return {
          ...product,
          ...(representative && !product.photoRefs?.length ? { photoRefs: [representative] } : {}),
          optionGroups: [
            ...(ave ? [ave] : []),
            ...(pai ? [pai] : []),
            ...(center ? [center] : []),
            ...(crosses ? [crosses] : []),
            ...other,
          ],
        };
      });
    return products.length ? [{ ...category, products }] : [];
  });
  return {
    ...doc,
    store: { ...doc.store, segment: 'artesanato' },
    categories,
    lost: [
      ...(!numberedCrosses && !modelCrosses && crosses
        ? [
            {
              scope: 'store' as const,
              code: 'ai_review',
              detail:
                'Os crucifixos sem marcação aparecem por cartela. Confira os modelos individuais nas fotos.',
            },
          ]
        : []),
      ...doc.lost.filter(
        (note) => !center || !/grupos separados|escolhas separadas/i.test(note.detail ?? ''),
      ),
      ...(center
        ? [
            {
              scope: 'store' as const,
              code: 'ai_review',
              detail:
                'Os dois álbuns de entremeios resinados foram reunidos em uma escolha. Cada opção identifica o modelo.',
            },
          ]
        : []),
    ],
  };
}
