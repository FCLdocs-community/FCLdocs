import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FontAwesomeIcon, faRocket, faCheck, faBolt, faBookOpen, StackedImageCycler } from './shared';
import { SCENES, EASTER_EGG_TEXT } from './scenes';
import { clamp01, getDwellProgress, getActiveIndex, getCurrentItemIndex } from './scrollMath';
import { buildSnapData } from './snapData';
import { useTouchFlickSnap, useScrollBlocker } from './useBoardPaging';
import styles from './index_new.module.css';
import sharedStyles from './shared.module.css';

/* =========================================================================
 *  滚动驱动首页（第二版·稳定版 + 快滑单场景吸附）
 *
 *  第二版优点（保留）：
 *  - 完全原生滚动；场景/条目由滚动进度直接推导，不靠 setTimeout 切换；
 *  - 任意时刻只渲染一个场景（sceneFade + key），结构上杜绝叠影；
 *  - 场景切换为一次 CSS 淡入。
 *
 *  本版新增（恢复「一次快滑只切换一个场景」）：
 *  - 触摸快滑（速度达阈值）松手时，吸附到「手势起始场景 ± 1」，严格最多一个场景；
 *  - 松手吸附后短暂锁定滚动，压制浏览器残余惯性；
 *  - 慢拖：不拦截、保持原生自由滚动（第二版手感）。
 *  - 滚轮/键盘：单次手势最多一个场景。
 * ========================================================================= */

const SCROLL_VH_PER_SCENE = 60;

// 吸附单位 = 条目（小场景）。大场景内每个条目、以及大场景首尾条目都是独立步进点。
const SCENE_SNAP = buildSnapData(SCENES);

/* =========================================================================
 *  Hook：滚动进度
 * ========================================================================= */
function useScrollProgress(spacerRef) {
  const [progress, setProgress] = useState(0);
  const rafRef = useRef(null);
  const tickingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const measure = () => {
      const el = spacerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const scrollTop = window.pageYOffset || document.documentElement.scrollTop || 0;
      const containerTop = rect.top + scrollTop;
      const scrollable = rect.height - window.innerHeight;
      const next = scrollable > 0 ? clamp01((scrollTop - containerTop) / scrollable) : 0;
      if (mountedRef.current) setProgress(next);
    };
    const onScroll = () => {
      if (tickingRef.current) return;
      tickingRef.current = true;
      rafRef.current = requestAnimationFrame(() => {
        measure();
        tickingRef.current = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    measure();
    return () => {
      mountedRef.current = false;
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [spacerRef]);

  return progress;
}

/* =========================================================================
 *  Hook：快滑单场景吸附（触摸）+ 滚轮/键盘单场景限位
 * ========================================================================= */
/* =========================================================================
 *  组件：滚动场景
 * ========================================================================= */
function ScrollScene({ title, items, progress, start, end, isFirstScene }) {
  const count = items.length || 1;
  const dwellProgress = getDwellProgress(progress, start, end);
  const currentIndex = getCurrentItemIndex(dwellProgress, count);
  const current = items[currentIndex] || items[0];
  const eager = isFirstScene && currentIndex === 0;

  return (
    <div className={styles.sceneContainer}>
      <div className={styles.scrollSceneInner}>
        <div className={styles.scrollSceneLeft}>
          <div className={styles.stickyImageWrap}>
            <div className={styles.sceneImageLayer} key={currentIndex}>
              {current.images ? (
                <StackedImageCycler
                  images={current.images}
                  interval={current.interval}
                  pauseDuration={current.pause}
                  alt={current.title}
                  eagerFirst={eager}
                />
              ) : (
                <img
                  src={current.image}
                  alt={current.title}
                  className={styles.sceneImage}
                  loading={eager ? 'eager' : 'lazy'}
                />
              )}
            </div>
          </div>
        </div>

        <div className={styles.scrollSceneRight}>
          {title && (
            <h2 className={styles.sceneTitle}>
              <FontAwesomeIcon icon={faRocket} className={sharedStyles.icon} />
              {title}
            </h2>
          )}
          {items.map((item, i) => {
            const isCurrent = i === currentIndex;
            const isPast = i < currentIndex;
            const style = isCurrent
              ? { opacity: 1, transform: 'translateX(0) scale(1)' }
              : isPast
                ? { opacity: 0.3, transform: 'translateX(-20px) scale(0.97)' }
                : { opacity: 0.5, transform: 'translateX(20px) scale(0.97)' };

            return (
              <div
                key={i}
                className={styles.scrollItem}
                style={{
                  ...style,
                  borderBottom: i < items.length - 1 ? '1px dashed var(--ifm-color-emphasis-300)' : 'none',
                }}
              >
                <span className={styles.scrollMarker} style={{ opacity: isCurrent ? 1 : 0 }}>
                  {isCurrent ? '▶' : ''}
                </span>
                <div className={styles.scrollItemContent}>
                  <h3 style={{ color: isCurrent ? 'var(--ifm-color-primary)' : 'var(--ifm-heading-color)' }}>
                    {!isFirstScene && <FontAwesomeIcon icon={faCheck} className={sharedStyles.checkIcon} />}
                    {item.title}
                  </h3>
                  {item.desc && <p>{item.desc}</p>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* 链接场景 */
function LinkScene({ icon, iconAlt, title, desc, link, linkText, image, external, brand }) {
  const isQQ = brand === 'qq';
  return (
    <div className={styles.sceneContainer}>
      <div className={`${styles.linkSceneInner} ${isQQ ? styles.linkSceneInnerQQ : ''}`}>
        {isQQ ? (
          <div className={styles.qqSceneCard}>
            <img src={image} alt={title} loading="lazy" className={styles.qqSceneImage} />
            <div className={styles.qqSceneContent}>
              <h3>{title}</h3>
              <p>{desc}</p>
              <a
                href={link}
                target={external ? '_blank' : undefined}
                rel={external ? 'noopener noreferrer' : undefined}
                className={sharedStyles.linkBtn}
              >
                {iconAlt}
                <span>{linkText}</span>
              </a>
            </div>
          </div>
        ) : (
          <>
            <div className={styles.linkSceneRight}>
              <img src={image} alt={title} loading="lazy" />
            </div>
            <div className={styles.linkSceneLeft}>
              <div className={sharedStyles.linkCard}>
                <div className={sharedStyles.linkIconWrap}>{icon}</div>
                <h3>{title}</h3>
                <p>{desc}</p>
                <a
                  href={link}
                  target={external ? '_blank' : undefined}
                  rel={external ? 'noopener noreferrer' : undefined}
                  className={sharedStyles.linkBtn}
                >
                  {iconAlt}
                  <span>{linkText}</span>
                </a>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* 彩蛋场景 */
function EasterEggScene() {
  return (
    <div className={styles.sceneContainer}>
      <div className={sharedStyles.easterEggInner}>
        <div className={sharedStyles.easterEggBadge}>
          <FontAwesomeIcon icon={faBolt} />
          彩蛋
        </div>
        <p className={sharedStyles.easterEggText}>{EASTER_EGG_TEXT}</p>
      </div>
    </div>
  );
}

/* 开始场景 */
function StartScene({ title, desc, linkText, onStart }) {
  return (
    <div className={styles.sceneContainer}>
      <div className={sharedStyles.startSceneInner}>
        <h2 className={sharedStyles.startSceneTitle}>{title}</h2>
        <p className={sharedStyles.startSceneDesc}>{desc}</p>
        <button type="button" className={sharedStyles.startBtn} onClick={onStart}>
          <FontAwesomeIcon icon={faBookOpen} />
          {linkText}
        </button>
      </div>
    </div>
  );
}

/* =========================================================================
 *  主页面
 * ========================================================================= */
function ScrollDrivenHome({ onStart }) {
  const scrollSpacerRef = useRef(null);
  const progress = useScrollProgress(scrollSpacerRef);
  useScrollBlocker(scrollSpacerRef, SCENES);
  useTouchFlickSnap(scrollSpacerRef, SCENE_SNAP);

  const activeIndex = useMemo(() => getActiveIndex(progress, SCENES), [progress]);
  const scene = SCENES[activeIndex];

  const renderScene = () => {
    switch (scene.type) {
      case 'scroll':
        return (
          <ScrollScene
            title={scene.title}
            items={scene.items}
            progress={progress}
            start={scene.start}
            end={scene.end}
            isFirstScene={activeIndex === 0}
          />
        );
      case 'link':
        return (
          <LinkScene
            icon={scene.icon}
            iconAlt={scene.iconAlt}
            title={scene.title}
            desc={scene.desc}
            link={scene.link}
            linkText={scene.linkText}
            image={scene.image}
            external={scene.external}
            brand={scene.brand}
          />
        );
      case 'easter':
        return <EasterEggScene />;
      case 'start':
        return (
          <StartScene title={scene.title} desc={scene.desc} linkText={scene.linkText} onStart={onStart} />
        );
      default:
        return null;
    }
  };

  return (
    <div className={styles.scrollDrivenContainer}>
      <div
        ref={scrollSpacerRef}
        className={styles.scrollSpacer}
        style={{ height: `${SCENES.length * SCROLL_VH_PER_SCENE}vh` }}
      >
        <div className={styles.stickyViewport}>
          <div className={styles.sceneFade} key={activeIndex}>
            {renderScene()}
          </div>
        </div>
      </div>
    </div>
  );
}

export default ScrollDrivenHome;
