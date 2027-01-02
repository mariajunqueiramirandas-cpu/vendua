import { useState, type ReactNode } from 'react';
import { cn } from '../../ui/cn.ts';
import { Sheet } from '../../ui/Sheet.tsx';
import { Toaster } from '../../ui/Toast.tsx';
import type { StoreLook } from './draft.ts';
import type { Spot } from './flow.ts';
import { MiniStore } from './MiniStore.tsx';
import { Ribbon, TRACKS, type RibbonProps } from './Ribbon.tsx';
import { StepMap } from './StepMap.tsx';
import { StoreStrip } from './StoreStrip.tsx';
import { SPOT_LINE, Vitrine } from './Vitrine.tsx';

/**
 * The one frame signup and the setup share, so making a store is a single journey: the ribbon, the
 * question, and the store taking shape beside it. Below 1200 px the store is a strip under the
 * ribbon (a tap opens it whole); from there on it stands in the shop window, with the map of steps
 * as a rail on the other side.
 */
export function JourneyFrame({
  ribbon,
  banner,
  map,
  drawer,
  look,
  spot,
  spark,
  title = 'Sua loja, ao vivo',
  line,
  strip = true,
  bar,
  turn,
  dir = 'fwd',
  children,
}: {
  ribbon: Omit<RibbonProps, 'onPlace'>;
  /** a line between the ribbon and the page (the plan waiting for its payment) */
  banner?: ReactNode;
  map?: Parameters<typeof StepMap>[0]['groups'] | undefined;
  /** the ribbon's place opens the map below 1200 px */
  drawer?: boolean;
  look: StoreLook;
  /** the part of the store the open question changes */
  spot: Spot | null;
  /** grows when an answer changed the store: its light swells once */
  spark: number;
  title?: string;
  /** under the window's shelf; by default, where the open question's answer lands */
  line?: ReactNode;
  /** the store above the question on phones: off where the screen shows it bigger itself */
  strip?: boolean;
  /** the screen ends in a bar that holds the bottom of the phone (StepFrame `big`) */
  bar?: boolean;
  /** changes with the step: the new one slides in */
  turn: string;
  dir?: 'fwd' | 'back';
  children: ReactNode;
}) {
  const [peek, setPeek] = useState(false);
  const [steps, setSteps] = useState(false);
  const mapLabel = 'passos';
  return (
    // a column as tall as the screen, so a step's bar can hold the bottom on phones (not while
    // typing: the keyboard covers the bottom). No tab bar here: toasts only clear the phone's inset
    <div className="[--tabbar-h:env(safe-area-inset-bottom)] kb:[--tabbar-h:0px] flex min-h-dvh min-w-0 flex-col overflow-x-clip kb:min-h-0">
      <Ribbon {...ribbon} onPlace={map && drawer ? () => setSteps(true) : undefined} />
      {banner}
      <div
        className={cn(
          'mx-auto grid w-full max-w-[84rem] flex-1 grid-cols-[minmax(0,1fr)] px-4 md:px-8 lg:pt-6',
          TRACKS,
          bar ? 'pb-[var(--kb,0px)] lg:pb-10' : 'pb-[calc(1.5rem+var(--kb,0px))] lg:pb-10',
        )}
      >
        <div className="hidden lg:sticky lg:top-[5.5rem] lg:-mx-2 lg:block lg:self-start lg:pt-2">
          {map ? <StepMap groups={map} label={mapLabel} /> : null}
        </div>

        <main className="mx-auto flex w-full max-w-xl flex-col lg:mx-0 lg:max-w-none lg:pt-2">
          {strip ? (
            // under the ribbon (56 px and its hairline), its own paper behind it so the question
            // scrolls away cleanly; a short screen needs the room more than the store
            <div className="sticky top-[calc(env(safe-area-inset-top)+3.6875rem)] z-20 -mx-4 bg-bg/95 px-4 pb-2 pt-2.5 backdrop-blur-sm md:-mx-8 md:px-8 lg:hidden kb:static [@media(max-height:620px)]:static">
              <StoreStrip look={look} spot={spot} spark={spark} onOpen={() => setPeek(true)} />
            </div>
          ) : null}
          <div
            key={turn}
            className={cn(
              'flex flex-1 flex-col space-y-6 pt-4 lg:pt-0',
              dir === 'back' ? 'animate-step-back' : 'animate-step-fwd',
            )}
          >
            {children}
          </div>
        </main>

        <Vitrine
          phone={
            <MiniStore
              look={look}
              spot={spot}
              // as tall as the window allows, never past 280 px wide
              className="w-[min(100%,280px,calc((100dvh-22rem)*0.47))]"
            />
          }
          accent={look.draft.accent}
          spark={spark}
          title={title}
          line={line ?? (spot ? SPOT_LINE[spot] : 'Cada resposta aparece aqui, na hora.')}
        />
      </div>

      {strip ? (
        <Sheet
          open={peek}
          onOpenChange={setPeek}
          title="Sua loja, ao vivo"
          description="É assim que o cliente vê. Toque nos produtos para testar."
        >
          <div className="mx-auto max-w-[300px] py-2">
            <MiniStore look={look} spot={spot} interactive />
          </div>
        </Sheet>
      ) : null}
      {map && drawer ? (
        <Sheet
          open={steps}
          onOpenChange={setSteps}
          title="Os passos da sua loja"
          description="Toque em qualquer um para ir direto."
        >
          <StepMap
            label={mapLabel}
            groups={map.map((g) => ({
              ...g,
              steps: g.steps.map((x) => ({
                ...x,
                onPick: x.onPick
                  ? () => {
                      setSteps(false);
                      x.onPick!();
                    }
                  : undefined,
              })),
            }))}
          />
        </Sheet>
      ) : null}
      <Toaster />
    </div>
  );
}
