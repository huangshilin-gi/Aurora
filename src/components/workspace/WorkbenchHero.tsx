import { useState, type FormEvent } from 'react';
import { ArrowUp, LoaderCircle, Plus } from 'lucide-react';
import styles from './Workbench.module.css';

export function WorkbenchHero({ busy, onCreate }: { busy: boolean; onCreate: (prompt?: string) => void }) {
  const [idea, setIdea] = useState('');

  function submitIdea(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (idea.trim()) onCreate(idea.trim());
  }

  return (
    <section className={styles.hero} aria-labelledby="home-title">
      <h1 id="home-title">你好，今天想要创作什么？</h1>
      <button type="button" className={styles.newCanvas} disabled={busy} onClick={() => onCreate()}>
        <span className={styles.plus}>
          {busy ? <LoaderCircle size={20} className="animate-spin" aria-hidden="true" /> : <Plus size={21} aria-hidden="true" />}
        </span>
        <span className={styles.newCanvasLabel}>{busy ? '正在新建…' : '新建画布'}</span>
      </button>
    </section>
  );
}
