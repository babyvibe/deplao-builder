/**
 * The intro of the AI agents (MCP) page, shown while MCP is off and again in its "Giới thiệu" tab:
 *  - a hero with the agents that work with Deplao and the main button;
 *  - "Một ngày với AI agent": real use cases as slides (what the person asks, which Deplao tools the agent calls, what
 *    Deplao does), in the style of the "Một ngày làm việc" section of deplaoapp.com;
 *  - why the person stays in control, and the three steps to start.
 * The use cases live in introSlides.ts (a test checks that every tool they name exists on the server).
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Button, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import {
  ArrowLeftIcon, ArrowRightIcon, BarChartIcon, CalendarIcon, CheckIcon, EyeOffIcon, FileTextIcon, LightningIcon, LockIcon, MegaphoneIcon,
  MessageSquareIcon, PlayIcon, ShieldIcon, SlidersIcon, StoreIcon, TerminalIcon, UsersIcon,
} from '@/components/common/icons';
import { cn } from '@/lib/cn';
import { getMcpAgentOrOther } from '../../../shared/mcp/clientCatalog';
import { tr } from '../../../shared/i18n';
import { mcpUseCases, type McpUseCase } from './introSlides';
import { toolLabel } from './labels';
import { AgentLogo, CopyButton } from './McpUi';

/** Agents shown in the hero, most used first. */
const HERO_AGENTS = ['claude-desktop', 'codex', 'gemini-cli', 'antigravity', 'cursor', 'vscode', 'windsurf', 'cline', 'zed', 'lm-studio', 'n8n', 'jetbrains'];

const SLIDE_ICONS: Record<string, React.ReactNode> = {
  unreplied: <MessageSquareIcon className="size-[1.375rem]" />,
  customers: <UsersIcon className="size-[1.375rem]" />,
  shop: <StoreIcon className="size-[1.375rem]" />,
  workflow: <LightningIcon className="size-[1.375rem]" />,
  campaign: <MegaphoneIcon className="size-[1.375rem]" />,
  groups: <UsersIcon className="size-[1.375rem]" />,
  files: <FileTextIcon className="size-[1.375rem]" />,
  tasks: <CalendarIcon className="size-[1.375rem]" />,
  report: <BarChartIcon className="size-[1.375rem]" />,
  run: <PlayIcon className="size-[1.375rem]" />,
  code: <TerminalIcon className="size-[1.375rem]" />,
};

const EASE_OUT = 'cubic-bezier(.23, 1, .32, 1)';

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

const twoDigits = (n: number) => String(n).padStart(2, '0');

// ─── Hero ────────────────────────────────────────────────────────────────────

function Hero({ cta, note }: { cta: React.ReactNode; note?: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-border/60 bg-card p-7">
      <p className="text-13 font-medium text-primary">{tr('Cho AI agent làm việc với Deplao')}</p>
      <h3 className="mt-2 max-w-3xl text-2xl font-semibold leading-tight tracking-[-0.015em] text-foreground">
        {tr('Ra lệnh bằng lời, AI làm việc trong Deplao')}
      </h3>
      <p className="mt-3 max-w-3xl text-15 leading-relaxed text-muted-foreground">
        {tr('Claude, ChatGPT, Gemini, Cursor… đọc tin nhắn, tra khách, tra đơn hàng, dựng workflow, soạn chiến dịch và làm báo cáo giúp bạn. AI nối thẳng vào Deplao trên máy này, bạn quyết định AI được làm gì.')}
      </p>
      <ul className="mt-5 flex flex-wrap items-center gap-2" aria-label={tr('AI dùng được với Deplao')}>
        {HERO_AGENTS.map((id) => {
          const name = getMcpAgentOrOther(id).name;
          return (
            <li key={id} title={name}>
              <AgentLogo agentId={id} size={32} />
              <span className="sr-only">{name}</span>
            </li>
          );
        })}
        <li className="pl-1 text-13 text-muted-foreground">{tr('và các AI khác có MCP')}</li>
      </ul>
      <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3">
        {cta}
        {note}
      </div>
    </section>
  );
}

// ─── Use-case slides ─────────────────────────────────────────────────────────

/** The mock agent window: the question, the Deplao tools the agent calls, its answer. */
function AgentWindow({ useCase }: { useCase: McpUseCase }) {
  const agent = getMcpAgentOrOther(useCase.agentId);
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-background">
      <div className="flex items-center gap-2.5 border-b border-border/60 px-4 py-2.5">
        <AgentLogo agentId={agent.id} size={22} />
        <span className="min-w-0 truncate text-13 font-medium text-foreground">{agent.name}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{tr('nối với Deplao')}</span>
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <p className="ml-auto max-w-[90%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2.5 text-sm leading-relaxed text-primary-foreground">
          {useCase.prompt}
        </p>
        <ol className="flex flex-col gap-1.5" aria-label={tr('Công cụ Deplao AI dùng')}>
          {useCase.tools.map((tool) => (
            <li key={tool} className="flex items-center gap-2 text-13 text-muted-foreground">
              <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center rounded-full bg-success/15 text-success">
                <CheckIcon className="size-2.5" />
              </span>
              <span className="min-w-0 truncate">{toolLabel(tool)}</span>
            </li>
          ))}
        </ol>
        <p className="mr-auto max-w-[90%] rounded-2xl rounded-bl-md bg-muted px-3.5 py-2.5 text-sm leading-relaxed text-foreground">
          {useCase.reply}
        </p>
      </div>
      <div className="flex items-center justify-end border-t border-border/60 px-4 py-2">
        <CopyButton value={useCase.prompt} label={tr('Chép câu lệnh')} ariaLabel={tr('Chép câu lệnh mẫu')} />
      </div>
    </div>
  );
}

function SlideBody({ useCase }: { useCase: McpUseCase }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-6">
      <AgentWindow useCase={useCase} />
      <div className="flex min-w-0 flex-col">
        <span aria-hidden="true" className="flex size-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
          {SLIDE_ICONS[useCase.id] ?? <LightningIcon className="size-[1.375rem]" />}
        </span>
        <h4 className="mt-4 text-xl font-semibold leading-tight tracking-[-0.01em] text-foreground">{useCase.title}</h4>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{useCase.summary}</p>
        <ul className="mt-4 flex flex-col gap-2">
          {useCase.points.map((point) => (
            <li key={point} className="flex items-start gap-2.5 text-sm text-foreground">
              <span aria-hidden="true" className="mt-0.5 shrink-0 text-primary"><CheckIcon className="size-4" /></span>
              <span>{point}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 flex items-start gap-2.5 rounded-lg border border-border/60 bg-muted/40 px-3.5 py-3 text-13 leading-relaxed text-foreground">
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-success"><ShieldIcon className="size-4" /></span>
          <span>{useCase.control}</span>
        </p>
        <p className="mt-auto pt-4 text-13 text-muted-foreground">{tr('Cần quyền: {{needs}}', { needs: useCase.needs })}</p>
      </div>
    </div>
  );
}

function UseCaseSlides() {
  const slides = mcpUseCases();
  const [current, setCurrent] = useState(slides[0].id);
  const index = Math.max(0, slides.findIndex((slide) => slide.id === current));
  const panelRef = useRef<HTMLDivElement | null>(null);
  // A change made with the mouse fades the new slide in; one made with the keyboard shows it at once (ui-motion).
  // `detail` is 0 for a click the keyboard made (Enter, Space, the arrow keys of the tab list).
  const animateNext = useRef(false);

  useLayoutEffect(() => {
    if (!animateNext.current) return;
    animateNext.current = false;
    const el = panelRef.current;
    if (!el || typeof el.animate !== 'function') return;
    const frames = prefersReducedMotion()
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ opacity: 0, transform: 'translateY(0.375rem)' }, { opacity: 1, transform: 'none' }];
    el.animate(frames, { duration: 200, easing: EASE_OUT });
  }, [current]);

  const go = (next: number, event: React.MouseEvent) => {
    animateNext.current = event.detail > 0;
    setCurrent(slides[(next + slides.length) % slides.length].id);
  };

  return (
    <section className="rounded-2xl border border-border/60 bg-card p-7">
      <p className="text-13 font-medium text-primary">{tr('Một ngày với AI agent')}</p>
      <h3 className="mt-2 text-xl font-semibold leading-tight tracking-[-0.01em] text-foreground">{tr('Bạn nói, AI làm trong Deplao')}</h3>
      <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">
        {tr('Mỗi thẻ là một việc có thật. Bấm để xem bạn hỏi gì, AI dùng công cụ nào của Deplao và kết quả ra sao.')}
      </p>

      <Tabs value={slides[index].id} onValueChange={setCurrent} variant="pills" className="mt-5">
        <TabsList aria-label={tr('Việc AI làm được')} className="flex flex-wrap gap-2 rounded-none bg-transparent p-0">
          {slides.map((slide) => {
            const active = slide.id === slides[index].id;
            return (
              <TabsTrigger
                key={slide.id}
                value={slide.id}
                onClick={(event) => { animateNext.current = event.detail > 0; }}
                className={cn(
                  'h-9 gap-2 rounded-full border border-border/60 bg-background px-3.5 shadow-none',
                  active && 'border-primary bg-primary text-primary-foreground shadow-none hover:text-primary-foreground',
                )}
              >
                <span className={cn('text-xs tabular-nums', active ? 'text-primary-foreground/80' : 'text-muted-foreground')}>{slide.time}</span>
                {slide.title}
              </TabsTrigger>
            );
          })}
        </TabsList>
        {slides.map((slide) => (
          <TabsContent key={slide.id} value={slide.id} className="mt-6">
            <div ref={panelRef}>
              <SlideBody useCase={slide} />
            </div>
          </TabsContent>
        ))}
      </Tabs>

      <div className="mt-6 flex items-center gap-3">
        <span className="text-13 tabular-nums text-muted-foreground">{`${twoDigits(index + 1)} / ${twoDigits(slides.length)}`}</span>
        <div aria-hidden="true" className="flex min-w-0 flex-1 gap-1">
          {slides.map((slide, i) => (
            <span key={slide.id} className={cn('h-1 flex-1 rounded-full', i <= index ? 'bg-primary' : 'bg-border')} />
          ))}
        </div>
        <Button variant="secondary" size="icon-sm" aria-label={tr('Việc trước')} onClick={(event) => go(index - 1, event)}>
          <ArrowLeftIcon className="size-4" />
        </Button>
        <Button variant="secondary" size="icon-sm" aria-label={tr('Việc tiếp theo')} onClick={(event) => go(index + 1, event)}>
          <ArrowRightIcon className="size-4" />
        </Button>
      </div>
    </section>
  );
}

// ─── Control and first steps ─────────────────────────────────────────────────

function ControlSection() {
  const items = [
    { icon: <SlidersIcon className="size-[1.125rem]" />, title: tr('Chọn AI được làm gì'), text: tr('Bật, tắt từng nhóm: chat, khách hàng, bán hàng, công việc, workflow, báo cáo. Chọn cả tài khoản AI được dùng.') },
    { icon: <ShieldIcon className="size-[1.125rem]" />, title: tr('Duyệt tin nếu muốn'), text: tr('Mặc định AI gửi ngay. Chọn Hỏi trước khi gửi thì mỗi tin hiện một thẻ để bạn duyệt hoặc từ chối.') },
    { icon: <LightningIcon className="size-[1.125rem]" />, title: tr('Thứ AI tạo ra đều tắt sẵn'), text: tr('Workflow AI dựng luôn tắt, chiến dịch AI soạn luôn là nháp. Bạn xem lại rồi mới bật.') },
    { icon: <FileTextIcon className="size-[1.125rem]" />, title: tr('Nhật ký và ngắt ngay'), text: tr('Tin AI gửi có chữ “AI gửi” cạnh giờ, mọi việc AI làm đều được ghi lại. Ngắt một AI hay tất cả chỉ với một nút.') },
    { icon: <EyeOffIcon className="size-[1.125rem]" />, title: tr('Hội thoại ẩn vẫn kín'), text: tr('Hội thoại Zalo bạn ẩn bằng mã PIN không hiện ra với AI.') },
    { icon: <LockIcon className="size-[1.125rem]" />, title: tr('Nối thẳng trên máy này'), text: tr('AI nối vào Deplao qua 127.0.0.1, không mở ra Internet. Nội dung AI đọc được gửi tới nhà cung cấp AI bạn dùng.') },
  ];
  return (
    <section>
      <h3 className="text-lg font-semibold leading-tight tracking-[-0.01em] text-foreground">{tr('Bạn luôn nắm quyền')}</h3>
      {/* 30% of the width: at most three in a row, so six cards never end in a half-empty line */}
      <ul className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(min(100%,max(16rem,30%)),1fr))] gap-4">
        {items.map((item) => (
          <li key={item.title} className="rounded-xl border border-border/60 bg-card p-5">
            <span aria-hidden="true" className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">{item.icon}</span>
            <p className="mt-3 text-sm font-semibold text-foreground">{item.title}</p>
            <p className="mt-1 text-13 leading-relaxed text-muted-foreground">{item.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function StepsSection() {
  const steps = [
    { title: tr('Bật MCP'), text: tr('Deplao mở một cổng cho AI ngay trên máy này.') },
    { title: tr('Chọn AI và quyền'), text: tr('Claude, ChatGPT, Cursor… Mọi quyền bật sẵn, bỏ bớt thứ không cần.') },
    { title: tr('Cài vào AI rồi hỏi thử'), text: tr('Bấm cài một lần hoặc dán cấu hình. Sau đó hỏi AI như hỏi một nhân viên.') },
  ];
  return (
    <section>
      <h3 className="text-lg font-semibold leading-tight tracking-[-0.01em] text-foreground">{tr('Bắt đầu trong 3 bước')}</h3>
      <ol className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-4">
        {steps.map((step, i) => (
          <li key={step.title} className="flex items-start gap-3 rounded-xl border border-border/60 bg-card p-5">
            <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
              {i + 1}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-foreground">{step.title}</span>
              <span className="mt-1 block text-13 leading-relaxed text-muted-foreground">{step.text}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ─── Page parts ──────────────────────────────────────────────────────────────

/** The whole intro. `cta` is the main button (turn MCP on, or connect an agent once it is on). */
export function McpIntroContent({ cta, note }: { cta: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="space-y-8">
      <Hero cta={cta} note={note} />
      <UseCaseSlides />
      <ControlSection />
      <StepsSection />
    </div>
  );
}

/** What the page shows while MCP is off: the intro with the button that turns it on (a first time goes on to the connect dialog). */
export default function McpIntro({ existingConnections, busy, onEnable }: {
  /** Connections kept from before (switching MCP off does not delete them). */
  existingConnections: number;
  busy: boolean;
  /** `connect` = open the connect dialog once it is running. */
  onEnable: (connect: boolean) => void;
}) {
  const hasConnections = existingConnections > 0;
  return (
    <McpIntroContent
      cta={(
        <Button loading={busy} onClick={() => onEnable(!hasConnections)}>
          {hasConnections ? tr('Bật MCP') : tr('Bật và kết nối AI agent…')}
        </Button>
      )}
      note={hasConnections ? (
        <p className="text-13 text-muted-foreground">
          {tr('Bạn đang có {{count}} kết nối từ trước. Bật lại là dùng tiếp, không phải cài lại.', { count: existingConnections })}
        </p>
      ) : undefined}
    />
  );
}
