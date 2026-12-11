import { ComponentProps, ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PhoneAbilityGroup, useAbilityGroups } from '@/fork/play/phone-abilities';
import { ProfileOutlined, TeamOutlined, ThunderboltOutlined, UserOutlined } from '@ant-design/icons';
import { ChoicesPanel } from '@/components/panels/hero/choices/choices-panel';
import { ErrorBoundary } from '@/components/controls/error-boundary/error-boundary';
import { HeaderText } from '@/components/controls/header-text/header-text';
import { HeroLogic } from '@/logic/hero-logic';
import { HeroViewPage } from '@/components/pages/heroes/hero-view/hero-view-page';
import { PhoneFeatures } from '@/fork/play/phone-features';
import { PhoneHeroDetails } from '@/fork/play/phone-hero-details';
import { PhoneMenu } from '@/fork/play/phone-menu';
import { PhoneTopBar } from '@/fork/play/phone-top-bar';
import { PhoneVitals } from '@/fork/play/phone-vitals';
import { RecentLogic } from '@/logic/recent-logic';
import { RetinuePanel } from '@/components/panels/hero/retinue/retinue-panel';
import { useHeroes } from '@/contexts/data-context';
import { useNavigation } from '@/hooks/use-navigation';
import { useParams } from 'react-router';
import { useTitle } from '@/hooks/use-title';

import './phone-hero-page.scss';

type Props = ComponentProps<typeof HeroViewPage> & {
	onShowFullSheet: () => void;
};

type PhoneTab = 'actions' | 'hero' | 'features' | 'retinue';

// How much shorter the vitals get when shrunk: keep in step with the --collapse sums in the styles
const VITALS_SHRINK = 25;

interface Jump {
	key: string;
	label: string;
}

/**
 * The hero sheet on a phone. It takes the same props as upstream's HeroViewPage, so every tap ends
 * in upstream's own windows (ability cards and rolls, vitals, resources, inventory, ...).
 */
export const PhoneHeroPage = (props: Props) => {
	const navigation = useNavigation();
	const { heroID } = useParams<{ heroID: string }>();
	const heroes = useHeroes();
	const hero = useMemo(() => heroes.find(h => h.id === heroID), [ heroID, heroes ]);
	const hasRetinue = !!hero && (HeroLogic.getCompanions(hero).length + HeroLogic.getFollowers(hero).length + HeroLogic.getRetainers(hero).length + HeroLogic.getSummons(hero).length + HeroLogic.getFixtures(hero).length) > 0;
	const tabKeys: PhoneTab[] = hasRetinue ? [ 'actions', 'hero', 'features', 'retinue' ] : [ 'actions', 'hero', 'features' ];
	// The tabs are pages side by side in a sideways pager, so a swipe moves to the next one.
	// The pager's position says which is showing (the retinue can go while its tab is open)
	const [ pageIndex, setPageIndex ] = useState<number>(0);
	const tab = tabKeys[Math.min(pageIndex, tabKeys.length - 1)];
	const [ menuOpen, setMenuOpen ] = useState<boolean>(false);
	const [ activeJump, setActiveJump ] = useState<string | null>(null);
	const pageRef = useRef<HTMLDivElement>(null);
	const vitalsRef = useRef<HTMLDivElement>(null);
	const pagerRef = useRef<HTMLDivElement>(null);
	const listRefs = useRef<Partial<Record<PhoneTab, HTMLDivElement | null>>>({});
	const collapseRef = useRef<number>(0);
	useTitle(hero?.name || 'Unnamed Hero');

	const recentID = hero?.id;
	useEffect(() => {
		if (recentID) {
			RecentLogic.add({ type: 'hero', id: recentID });
		}
	}, [ recentID ]);

	const groups = useAbilityGroups(hero, props.sourcebooks);

	// The vitals float over the list, which starts below them behind a spacer as tall as the full
	// vitals. They shrink as the list scrolls, by exactly as much as it scrolls (VITALS_SHRINK), so
	// their bottom edge stays on the list's first row and nothing below them ever moves on its own
	const setCollapse = (collapse: number) => {
		collapseRef.current = collapse;
		pageRef.current?.style.setProperty('--collapse', String(collapse));
	};

	// The spacer's height: the vitals' full height, whatever they currently show (conditions, say)
	const hasHero = hero !== undefined;
	useLayoutEffect(() => {
		const vitals = vitalsRef.current;
		if (!vitals) {
			return;
		}
		const measure = () => {
			const full = Math.round(vitals.getBoundingClientRect().height + (VITALS_SHRINK * collapseRef.current));
			pageRef.current?.style.setProperty('--vitals-height', `${full}px`);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(vitals);
		return () => observer.disconnect();
	}, [ heroID, hasHero ]);

	// The vitals' height once fully shrunk, which is where the list's visible part starts
	const getVitalsShrunkHeight = () => (vitalsRef.current?.getBoundingClientRect().height ?? 0) - (VITALS_SHRINK * (1 - collapseRef.current));

	// Each tab's list has its own scroll, so its own amount of shrink. Mid-swipe, the vitals blend
	// the two pages' amounts by how far the swipe has got
	const getListCollapse = (key: PhoneTab | undefined) => {
		const list = key ? listRefs.current[key] : null;
		return list ? Math.max(0, Math.min(1, list.scrollTop / VITALS_SHRINK)) : 0;
	};

	const updateCollapse = () => {
		const pager = pagerRef.current;
		if (!pager || !pager.clientWidth) {
			return;
		}
		const position = Math.max(0, pager.scrollLeft / pager.clientWidth);
		const left = Math.floor(position);
		const from = getListCollapse(tabKeys[left]);
		const to = tabKeys[left + 1] ? getListCollapse(tabKeys[left + 1]) : from;
		setCollapse(from + ((to - from) * (position - left)));
	};

	const onPagerScroll = () => {
		const pager = pagerRef.current;
		if (!pager || !pager.clientWidth) {
			return;
		}
		updateCollapse();
		const index = Math.min(tabKeys.length - 1, Math.max(0, Math.round(pager.scrollLeft / pager.clientWidth)));
		if (index !== pageIndex) {
			setPageIndex(index);
		}
	};

	// Shrinks the vitals, and highlights the jump chip for the section at the top of the scroll
	const onListScroll = (key: PhoneTab) => {
		updateCollapse();
		const content = listRefs.current[key];
		if (key !== 'actions' || !content) {
			return;
		}
		const chips = content.querySelector<HTMLElement>('.phone-jumps')?.offsetHeight ?? 0;
		const top = content.getBoundingClientRect().top + getVitalsShrunkHeight() + chips;
		const sections = [ ...content.querySelectorAll<HTMLElement>('[data-section]') ];
		const current = sections.filter(s => s.getBoundingClientRect().top <= top).pop() ?? sections[0];
		setActiveJump(current?.dataset.section ?? null);
	};

	// Another hero starts on its first tab, at the top
	useEffect(() => {
		pagerRef.current?.scrollTo({ left: 0 });
		Object.values(listRefs.current).forEach(list => list?.scrollTo({ top: 0 }));
		setPageIndex(0);
		setActiveJump(null);
		setCollapse(0);
	}, [ heroID ]);

	// Keeps the highlighted jump chip visible in its own sideways-scrolling row. This scrolls the row
	// only: scrollIntoView would also scroll the list, and cancel a jump that is under way
	useEffect(() => {
		const row = listRefs.current.actions?.querySelector<HTMLElement>('.phone-jumps');
		const chip = row?.querySelector<HTMLElement>('.phone-jump.active');
		if (!row || !chip) {
			return;
		}
		const rowBox = row.getBoundingClientRect();
		const chipBox = chip.getBoundingClientRect();
		if (chipBox.left < rowBox.left || chipBox.right > rowBox.right) {
			row.scrollBy({ left: chipBox.left - rowBox.left - 16, behavior: 'smooth' });
		}
	}, [ activeJump ]);

	if (!hero) {
		// Upstream's page explains a missing hero
		return <HeroViewPage {...props} />;
	}

	const jumpTo = (key: string) => {
		const content = listRefs.current.actions;
		const target = content?.querySelector<HTMLElement>(`[data-section='${key}']`);
		if (content && target) {
			// Lands the section title just under the shrunk vitals and the sticky chip row
			const chips = content.querySelector<HTMLElement>('.phone-jumps')?.offsetHeight ?? 0;
			const top = content.scrollTop + target.getBoundingClientRect().top - content.getBoundingClientRect().top - getVitalsShrunkHeight() - chips;
			content.scrollTo({ top: top, behavior: 'smooth' });
		}
	};

	const getJumps = (jumps: Jump[]) => (
		<div className='phone-jumps'>
			{
				jumps.map((j, n) => (
					<button
						type='button'
						key={j.key}
						className={(activeJump ?? jumps[0].key) === j.key || (!activeJump && n === 0) ? 'phone-jump active' : 'phone-jump'}
						onClick={() => jumpTo(j.key)}
					>
						{j.label}
					</button>
				))
			}
		</div>
	);

	const abilityJumps = groups.map(g => ({ key: g.key, label: `${g.short} ${g.abilities.length}` }));
	const abilitySections = groups.map(g => (
		<PhoneAbilityGroup key={g.key} group={g} hero={hero} onSelect={a => props.showAbility(a, hero)} />
	));

	const details = (
		<PhoneHeroDetails
			hero={hero}
			sourcebooks={props.sourcebooks}
			onSelectCharacteristic={ch => props.showCharacteristic(ch, hero)}
			onShowState={type => props.showHeroState(hero, type)}
			onShowReference={page => props.showHeroReference(hero, page)}
		/>
	);

	const choices = (
		<section className='phone-section' data-section='background'>
			<HeaderText className='phone-section-title'>Background</HeaderText>
			<ChoicesPanel
				hero={hero}
				sourcebooks={props.sourcebooks}
				onSelectAncestry={props.showAncestry}
				onSelectCulture={props.showCulture}
				onSelectCareer={props.showCareer}
				onSelectClass={props.showClass}
				onSelectComplication={props.showComplication}
				onSelectDomain={props.showDomain}
				onSelectKit={props.showKit}
				onSelectTitle={props.showTitle}
				onShowState={type => props.showHeroState(hero, type)}
			/>
		</section>
	);

	const features = (
		<div className='phone-features'>
			<PhoneFeatures hero={hero} onSelectFeature={f => props.showFeature(f, hero)} />
		</div>
	);

	const retinue = hasRetinue ?
		<section className='phone-section' data-section='retinue'>
			<HeaderText className='phone-section-title'>Retinue</HeaderText>
			<RetinuePanel hero={hero} sourcebooks={props.sourcebooks} onSelectMonster={props.showMonster} onSelectFollower={props.showFollower} onSelectFixture={props.showFixture} />
		</section>
		: null;

	const pages: Record<PhoneTab, ReactNode> = {
		actions: <>{getJumps(abilityJumps)}{abilitySections}</>,
		hero: <>{details}{choices}</>,
		features: features,
		retinue: retinue
	};

	const tabInfo: Record<PhoneTab, { label: string, icon: ReactNode }> = {
		actions: { label: 'Actions', icon: <ThunderboltOutlined /> },
		hero: { label: 'Hero', icon: <UserOutlined /> },
		features: { label: 'Features', icon: <ProfileOutlined /> },
		retinue: { label: 'Retinue', icon: <TeamOutlined /> }
	};

	// A tapped tab slides its page in, as a swipe would
	const showTab = (index: number) => {
		const pager = pagerRef.current;
		pager?.scrollTo({ left: index * pager.clientWidth, behavior: 'smooth' });
	};

	const tabs = tabKeys.map(key => ({ key: key, ...tabInfo[key] }));
	const tabBar = (
		<nav className='phone-tab-bar'>
			{
				tabs.map((t, n) => (
					<button type='button' key={t.key} className={t.key === tab ? 'phone-tab active' : 'phone-tab'} onClick={() => showTab(n)}>
						{t.icon}
						<span>{t.label}</span>
					</button>
				))
			}
		</nav>
	);

	return (
		<ErrorBoundary>
			<div className='phone-hero-page' ref={pageRef}>
				<PhoneTopBar hero={hero} onBack={() => navigation.goToHeroList(hero.folder)} onMenu={() => setMenuOpen(true)} />
				<div className='phone-body'>
					<div className='phone-vitals-float' ref={vitalsRef}>
						<PhoneVitals hero={hero} onShowState={type => props.showHeroState(hero, type)} />
					</div>
					<div className='phone-pager' ref={pagerRef} onScroll={onPagerScroll}>
						{
							tabKeys.map(key => (
								<div
									key={key}
									className='phone-content'
									data-tab={key}
									ref={element => { listRefs.current[key] = element; }}
									onScroll={() => onListScroll(key)}
								>
									<div className='phone-vitals-spacer' />
									<ErrorBoundary>{pages[key]}</ErrorBoundary>
								</div>
							))
						}
					</div>
				</div>
				{tabBar}
				<PhoneMenu
					hero={hero}
					open={menuOpen}
					onClose={() => setMenuOpen(false)}
					onShowState={type => props.showHeroState(hero, type)}
					onEdit={() => navigation.goToHeroEdit(hero.id, 'details')}
					onCopy={() => props.copyHero(hero)}
					onExport={() => props.exportHeroData(hero)}
					onDelete={() => props.deleteHero(hero)}
					onFullSheet={props.onShowFullSheet}
					onBack={() => navigation.goToHeroList(hero.folder)}
				/>
			</div>
		</ErrorBoundary>
	);
};
