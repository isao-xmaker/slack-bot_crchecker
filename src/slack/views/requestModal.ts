import type { KnownBlock, ModalView, PlainTextOption } from '@slack/types';
import type { ChannelBindingRow, ClientRow, ProductCategoryRow, ProductRow } from '../../db/types.js';
import { IDS, MEDIA_OPTIONS, TARGET_OPTIONS } from '../ids.js';

export interface RequestModalMetadata {
  channelId: string;
  /** 不足情報の補完時：既存の依頼ID（この依頼を更新して審査する） */
  requestId?: string;
  threadTs?: string;
}

export interface RequestModalData {
  clients: ClientRow[];
  products: ProductRow[];
  categories: ProductCategoryRow[];
  binding: ChannelBindingRow | null;
  /** 既存依頼の補完時は画像・コピー入力欄を出さない */
  completingExisting: boolean;
  prefill?: { copy?: string | null; productId?: string | null; clientId?: string | null; categoryCode?: string | null; media?: string | null };
}

const MAX_OPTIONS = 100;

function opt(text: string, value: string): PlainTextOption {
  return { text: { type: 'plain_text', text: text.slice(0, 75) }, value };
}

export function buildRequestModal(meta: RequestModalMetadata, data: RequestModalData): ModalView {
  const clientName = new Map(data.clients.map((c) => [c.id, c.name]));
  const productOptions = data.products.slice(0, MAX_OPTIONS).map((p) => opt(`${clientName.get(p.client_id) ?? '?'} ／ ${p.name}`, p.id));
  const clientOptions = data.clients.slice(0, MAX_OPTIONS).map((c) => opt(c.name, c.id));
  const categoryOptions = data.categories.map((c) => opt(c.name, c.code));
  const mediaOptions = MEDIA_OPTIONS.map((m) => opt(m, m));

  const initialProduct = data.prefill?.productId ?? data.binding?.product_id ?? null;
  const initialClient = data.prefill?.clientId ?? data.binding?.client_id ?? null;
  const initialCategory = data.prefill?.categoryCode ?? data.binding?.category_code ?? null;
  const initialMedia = data.prefill?.media ?? data.binding?.default_media ?? null;

  const find = (opts: PlainTextOption[], v: string | null): PlainTextOption | undefined => (v ? opts.find((o) => o.value === v) : undefined);

  const blocks: KnownBlock[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: '商品を選ぶと、登録済みのクライアント・商材区分・訴求可能範囲・エビデンスを参照して審査します。未登録の商品は、クライアントと商材区分を選んでください。',
      },
    },
  ];

  if (productOptions.length > 0) {
    const initial = find(productOptions, initialProduct);
    blocks.push({
      type: 'input',
      block_id: IDS.product,
      optional: true,
      label: { type: 'plain_text', text: '商品' },
      element: {
        type: 'static_select',
        action_id: IDS.product,
        placeholder: { type: 'plain_text', text: 'クライアント ／ 商品' },
        options: productOptions,
        ...(initial ? { initial_option: initial } : {}),
      },
    });
  }

  if (clientOptions.length > 0) {
    const initial = find(clientOptions, initialClient);
    blocks.push({
      type: 'input',
      block_id: IDS.client,
      optional: true,
      label: { type: 'plain_text', text: 'クライアント（商品未選択時）' },
      element: {
        type: 'static_select',
        action_id: IDS.client,
        options: clientOptions,
        ...(initial ? { initial_option: initial } : {}),
      },
    });
  }

  {
    const initial = find(categoryOptions, initialCategory);
    blocks.push({
      type: 'input',
      block_id: IDS.category,
      optional: true,
      label: { type: 'plain_text', text: '商材区分（商品未選択時は必須）' },
      hint: { type: 'plain_text', text: '区分が不明なまま審査すると、区分で結論が変わる論点は「判定保留」になります。' },
      element: {
        type: 'static_select',
        action_id: IDS.category,
        options: categoryOptions,
        ...(initial ? { initial_option: initial } : {}),
      },
    });
  }

  {
    const initial = find(mediaOptions, initialMedia);
    blocks.push({
      type: 'input',
      block_id: IDS.media,
      optional: true,
      label: { type: 'plain_text', text: '媒体' },
      element: { type: 'static_select', action_id: IDS.media, options: mediaOptions, ...(initial ? { initial_option: initial } : {}) },
    });
  }

  blocks.push({
    type: 'input',
    block_id: IDS.targets,
    optional: true,
    label: { type: 'plain_text', text: '審査対象' },
    element: {
      type: 'checkboxes',
      action_id: IDS.targets,
      options: TARGET_OPTIONS.map((t) => opt(t.label, t.value)),
      initial_options: TARGET_OPTIONS.filter((t) => t.value !== 'set').map((t) => opt(t.label, t.value)),
    },
  });

  if (!data.completingExisting) {
    blocks.push(
      {
        type: 'input',
        block_id: IDS.files,
        optional: true,
        label: { type: 'plain_text', text: '画像（バナー・静止画）' },
        element: {
          type: 'file_input',
          action_id: IDS.files,
          filetypes: ['png', 'jpg', 'jpeg', 'webp', 'gif'],
          max_files: 10,
        },
      },
      {
        type: 'input',
        block_id: IDS.copy,
        optional: true,
        label: { type: 'plain_text', text: '広告コピー・見出し・CTA' },
        element: {
          type: 'plain_text_input',
          action_id: IDS.copy,
          multiline: true,
          max_length: 3000,
          ...(data.prefill?.copy ? { initial_value: data.prefill.copy.slice(0, 3000) } : {}),
        },
      },
    );
  }

  blocks.push({
    type: 'input',
    block_id: IDS.extra,
    optional: true,
    label: { type: 'plain_text', text: '補足（訴求の意図、配信面、注意してほしい点など）' },
    element: { type: 'plain_text_input', action_id: IDS.extra, multiline: true, max_length: 1500 },
  });

  return {
    type: 'modal',
    callback_id: IDS.requestModal,
    private_metadata: JSON.stringify(meta),
    title: { type: 'plain_text', text: '薬事・景表チェック' },
    submit: { type: 'plain_text', text: '審査する' },
    close: { type: 'plain_text', text: 'キャンセル' },
    blocks,
  };
}

export function buildFeedbackModal(meta: { requestId: string; findingId: string | null; verdict: string; channelId: string; threadTs: string }, title: string): ModalView {
  return {
    type: 'modal',
    callback_id: IDS.feedbackModal,
    private_metadata: JSON.stringify(meta),
    title: { type: 'plain_text', text: title.slice(0, 24) },
    submit: { type: 'plain_text', text: '送信' },
    close: { type: 'plain_text', text: 'キャンセル' },
    blocks: [
      {
        type: 'input',
        block_id: IDS.comment,
        label: { type: 'plain_text', text: meta.verdict === 'missed' ? '見逃していた点（箇所・理由）' : 'コメント' },
        element: { type: 'plain_text_input', action_id: IDS.comment, multiline: true, max_length: 2000 },
      },
      {
        type: 'context',
        elements: [{ type: 'mrkdwn', text: 'フィードバックは責任者の承認後にナレッジへ反映されます。' }],
      },
    ],
  };
}
