/**
 * `agent-tools-v1` — 대화 패널이 쓰는 AI 도구를 embed 호스트(MCP 서버)에 그대로 연다.
 *
 * 도구·schema·입력 검증·실행 함수는 내장 대화와 같다. 다른 점은 승인 카드가 없다는 것뿐이다:
 * `apply` 는 곧바로 적용하고(호스트가 변경 목록을 보인다), `propose` 는 제안만 만들고 문서를
 * 바꾸지 않는다. 쓰기 한 번은 `host.transaction` 한 번 — undo 한 단계다.
 */
import type {
  RhwpAgentToolCallOptionsV1,
  RhwpAgentToolDefV1,
  RhwpAgentToolProposalV1,
  RhwpAgentToolResultV1,
} from '../../../npm/editor/index.js';
import type { AiToolCall, AiToolDef } from '../ai/provider/types.ts';
import { COMMAND_TOOL_DEFS, isCommandTool, prepareCommand, type CommandHost } from '../ai/tools/command-tools.ts';
import { READ_TOOL_DEFS, runReadTool, type ToolHost } from '../ai/tools/read-tools.ts';
import { validateToolInput, type ToolSchema } from '../ai/tools/schema-validate.ts';
import {
  NO_DOCUMENT_MESSAGE,
  applyProposal,
  prepareFailure,
  proposalContent,
  runDirectCommandTool,
  type ToolFailure,
} from '../ai/tools/tool-execution.ts';
import { createBoundaryId } from '../ai/tools/untrusted.ts';
import { WRITE_TOOL_DEFS, prepareWrite, type WriteHost, type WriteProposal } from '../ai/tools/write-tools.ts';

/**
 * 호스트에 열지 않는 도구. 새 문서는 호스트가 새 탭으로 열고, 그림은 파일 선택 창이 있어야 한다.
 */
const EXCLUDED = new Set(['create_document', 'insert_picture']);

type Kind = RhwpAgentToolDefV1['kind'];

const TOOLS: ReadonlyMap<string, { def: AiToolDef; kind: Kind }> = new Map(
  ([[READ_TOOL_DEFS, 'read'], [WRITE_TOOL_DEFS, 'write'], [COMMAND_TOOL_DEFS, 'command']] as const)
    .flatMap(([defs, kind]) => defs.map((def) => [def.name, { def, kind }] as const))
    .filter(([name]) => !EXCLUDED.has(name)),
);

/** 도구가 쓰는 호스트 표면 — `PluginHost` 의 부분집합. */
export type AgentToolsHost = ToolHost & CommandHost & Pick<WriteHost, 'read' | 'transaction'>;

export interface AgentToolsDeps {
  host: AgentToolsHost;
  hasDocument(): boolean;
  /** 열린 문서의 세대 — 문서를 열 때마다 바뀐다. */
  documentEpoch(): number;
  changeSeq(): number;
  /** 적용이 끝난 직후 부른다 — 콘텐츠 변경 이벤트의 사유를 `agent-edit` 로 만든다. */
  markAgentEdit(): void;
}

export interface AgentTools {
  list(): RhwpAgentToolDefV1[];
  call(name: string, input: unknown, options?: RhwpAgentToolCallOptionsV1): Promise<RhwpAgentToolResultV1>;
}

const CODE_OF: Record<ToolFailure, NonNullable<RhwpAgentToolResultV1['code']>> = {
  refused: 'REFUSED', released: 'NO_DOCUMENT', failed: 'FAILED',
};

function toProposal(proposal: WriteProposal): RhwpAgentToolProposalV1 {
  return {
    tool: proposal.tool,
    location: { ...proposal.location },
    prefix: proposal.prefix,
    removed: proposal.removed,
    inserted: proposal.inserted,
    suffix: proposal.suffix,
    ...(proposal.format ? { format: { ...proposal.format } } : {}),
    ...(proposal.note ? { note: proposal.note } : {}),
  };
}

export function createAgentTools(deps: AgentToolsDeps): AgentTools {
  const { host } = deps;
  const writeHost: WriteHost = {
    read: (fn) => host.read(fn),
    transaction: (label, fn) => host.transaction(label, fn),
    // create_document 는 위에서 뺐다.
    createBlankDocument: async () => false,
  };

  const run = async (
    name: string,
    input: unknown,
    options: RhwpAgentToolCallOptionsV1,
  ): Promise<RhwpAgentToolResultV1> => {
    const before = deps.hasDocument() ? deps.changeSeq() : 0;
    const result = (
      ok: boolean,
      content: string,
      extra: Partial<Pick<RhwpAgentToolResultV1, 'code' | 'proposal' | 'applied'>> = {},
    ): RhwpAgentToolResultV1 => ({
      schemaVersion: 1,
      ok,
      content,
      isError: !ok,
      applied: false,
      documentEpoch: deps.hasDocument() ? deps.documentEpoch() : 0,
      changeSeqBefore: before,
      changeSeqAfter: deps.hasDocument() ? deps.changeSeq() : 0,
      ...extra,
    });

    const tool = TOOLS.get(name);
    if (!tool) return result(false, `Unknown tool: ${name}`, { code: 'UNKNOWN_TOOL' });
    const checked = validateToolInput(tool.def.inputSchema as unknown as ToolSchema, input);
    if (!checked.ok) return result(false, `Invalid input: ${checked.error}`, { code: 'INVALID_INPUT' });
    if (!deps.hasDocument()) return result(false, NO_DOCUMENT_MESSAGE, { code: 'NO_DOCUMENT' });
    // 확인과 적용 사이에 await 가 없어야 한다 — 그 사이 사람 편집이 끼어들지 않는다.
    // changeSeq 는 문서를 열 때마다 0 부터라, 다시 연 문서는 세대로 가려낸다.
    const epoch = deps.documentEpoch();
    if (tool.kind !== 'read' && options.expectedDocumentEpoch !== undefined && options.expectedDocumentEpoch !== epoch) {
      return result(false, `A different document is loaded now (documentEpoch ${epoch}, expected `
        + `${options.expectedDocumentEpoch}). Read it again before changing it.`, { code: 'STALE' });
    }
    if (tool.kind !== 'read' && options.expectedChangeSeq !== undefined && options.expectedChangeSeq !== before) {
      return result(false, `The document changed (changeSeq ${before}, expected ${options.expectedChangeSeq}). `
        + 'Read it again before changing it.', { code: 'STALE' });
    }

    const boundaryId = options.boundaryId ?? createBoundaryId();
    const call: AiToolCall = { id: boundaryId, name, input };
    if (tool.kind === 'read' || (isCommandTool(name) && name !== 'run_command')) {
      const outcome = tool.kind === 'read'
        ? runReadTool(host, call, boundaryId)
        : runDirectCommandTool(host, call, boundaryId);
      return result(outcome.ok, outcome.content, outcome.ok ? {} : { code: CODE_OF[outcome.failure] });
    }

    let proposal: WriteProposal;
    try {
      proposal = name === 'run_command' ? prepareCommand(host, call) : prepareWrite(writeHost, call);
    } catch (error) {
      const failure = prepareFailure(name, error);
      return result(false, failure.message, { code: CODE_OF[failure.failure] });
    }
    if (options.mode === 'propose') {
      return result(true, proposalContent(proposal, boundaryId, false), { proposal: toProposal(proposal) });
    }
    const applied = await applyProposal(proposal, name);
    if (!applied.ok) {
      return result(false, applied.message, { code: CODE_OF[applied.failure], proposal: toProposal(proposal) });
    }
    deps.markAgentEdit();
    return result(true, proposalContent(proposal, boundaryId, true), { proposal: toProposal(proposal), applied: true });
  };

  // 호출은 하나씩 처리한다 — 실패한 적용의 화면 복구가 끝나기 전에 다음 쓰기를 시작하지 않는다.
  let queue: Promise<unknown> = Promise.resolve();

  return {
    list: () => [...TOOLS.values()].map(({ def, kind }) => ({
      name: def.name, description: def.description, inputSchema: def.inputSchema, kind,
    })),
    call: (name, input, options = {}) => {
      const next = queue.then(() => run(name, input, options));
      queue = next.catch(() => {});
      return next;
    },
  };
}
