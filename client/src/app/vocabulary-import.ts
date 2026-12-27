import { element } from '../dom.ts';
import { errorMessage } from '../../../shared/validation.ts';
import type { VocabularyDeck } from '../vocabulary/vocabulary.ts';

interface VocabularyImport {
  template: () => void;
  read: (name: string, csv: string) => Promise<VocabularyDeck>;
  exists: (id: string) => boolean;
  save: (deck: VocabularyDeck, csv: string, practice: boolean) => Promise<void>;
}

export function setupVocabularyImport(dialog: HTMLDialogElement, options: VocabularyImport) {
  const form = element<HTMLFormElement>(dialog, 'form');
  const input = element<HTMLInputElement>(form, '#import-file');
  const preview = element(form, '#import-preview');
  const error = element(form, '#import-error');
  const close = element<HTMLButtonElement>(form, '#close-import');
  const practice = element<HTMLButtonElement>(form, '[value="practice"]');
  const library = element<HTMLButtonElement>(form, '[value="library"]');
  let selection: { deck: VocabularyDeck; csv: string } | undefined;
  let saving = false;

  function reset() {
    selection = undefined;
    preview.textContent = error.textContent = '';
    practice.disabled = library.disabled = true;
    practice.textContent = '导入并练习';
    library.textContent = '仅添加到单词本';
  }

  function ready() {
    const duplicate = !!selection && options.exists(selection.deck.id);
    practice.disabled = library.disabled = !selection || saving;
    practice.textContent = duplicate ? '切换并练习' : '导入并练习';
    library.textContent = duplicate ? '查看我的单词本' : '仅添加到单词本';
  }

  element(form, '#import-template').onclick = options.template;
  close.onclick = () => dialog.close();
  dialog.addEventListener('cancel', (event) => { if (saving) event.preventDefault(); });
  // A queued close event can arrive after the next file has been selected.
  dialog.addEventListener('close', () => { if (!dialog.open) selection = undefined; });
  input.addEventListener('change', async () => {
    reset();
    const file = input.files?.[0];
    if (!file) return;
    preview.textContent = '正在检查文件…';
    try {
      const csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      const name = file.name.replace(/\.csv$/i, '').trim() || '导入词库';
      const deck = await options.read(name, csv);
      if (!dialog.open || input.files?.[0] !== file) return;
      selection = { deck, csv };
      const excluded = deck.words.length - deck.eligible.length;
      preview.textContent = [
        options.exists(deck.id) ? `已添加「${deck.name}」，保留原学习进度。` : '',
        `${deck.eligible.length} 个可练习词，含 ${deck.eligible.slice(0, 3).map(word => word.term).join('、')}。`,
        excluded ? `另有 ${excluded} 词缺少中文释义，仅供浏览。` : '',
      ].join('');
      ready();
    } catch (cause) {
      if (!dialog.open || input.files?.[0] !== file) return;
      preview.textContent = '';
      error.textContent = cause instanceof TypeError ? '无法读取文件，请选择 UTF-8 编码的 CSV。' : errorMessage(cause);
    }
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!selection || saving) return;
    saving = input.disabled = close.disabled = true;
    ready();
    error.textContent = '';
    try {
      await options.save(selection.deck, selection.csv, event.submitter !== library);
      dialog.close();
    } catch (cause) {
      error.textContent = errorMessage(cause);
    } finally {
      saving = input.disabled = close.disabled = false;
      ready();
    }
  });
  return () => {
    form.reset();
    reset();
    dialog.showModal();
  };
}
