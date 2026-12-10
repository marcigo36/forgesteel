import { ComponentProps, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { PhoneAbilityGroup, useAbilityGroups } from '@/table/play/phone-abilities';
import { ProfileOutlined, TeamOutlined, ThunderboltOutlined, UserOutlined } from '@ant-design/icons';
import { ChoicesPanel } from '@/components/panels/hero/choices/choices-panel';
import { ErrorBoundary } from '@/components/controls/error-boundary/error-boundary';
import { FeaturesPanel } from '@/components/panels/hero/features/features-panel';
import { HeaderText } from '@/components/controls/header-text/header-text';
import { HeroLogic } from '@/logic/hero-logic';
import { HeroViewPage } from '@/components/pages/heroes/hero-view/hero-view-page';
import { PhoneHeroDetails } from '@/table/play/phone-hero-details';
import { PhoneMenu } from '@/table/play/phone-menu';
import { PhoneTopBar } from '@/table/play/phone-top-bar';
import { PhoneVitals } from '@/table/play/phone-vitals';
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
	const [ chosenTab, setTab ] = useState<PhoneTab>('actions');
	const hasRetinue = !!hero && (HeroLogic.getCompanions(hero).length + HeroLogic.getFollowers(hero).length + HeroLogic.getRetainers(hero).length + HeroLogic.getSummons(hero).length + HeroLogic.getFixtures(hero).length) > 0;
	// The retinue can go while its tab is open (changed on another device, say): show Actions then
	const tab: PhoneTab = (chosenTab === 'retinue' && !hasRetinue) ? 'actions' : chosenTab;
	const [ menuOpen, setMenuOpen ] = useState<boolean>(false);
	const [ activeJump, setActiveJump ] = useState<string | null>(null);
	const [ condensed, setCondensed ] = useState<boolean>(false);
	const contentRef = useRef<HTMLDivElement>(null);
	useTitle(hero?.name || 'Unnamed Hero');

	const recentID = hero?.id;
	useEffect(() => {
		if (recentID) {
			RecentLogic.add({ type: 'hero', id: recentID });
		}
	}, [ recentID ]);

	const groups = useAbilityGroups(hero, props.sourcebooks);

	// Highlights the jump chip for the section at the top of the scroll
	const onScroll = () => {
		const content = contentRef.current;
		if (!content) {
			return;
		}
		// Once the player scrolls into the list, the vitals shrink to one line to give it room
		// (with a gap between the two thresholds, so a list that only just scrolls can't flicker)
		if (content.scrollTop > 40) {
			setCondensed(true);
		} else if (content.scrollTop < 4) {
			setCondensed(false);
		}
		const top = content.getBoundingClientRect().top + 48;
		const sections = [ ...content.querySelectorAll<HTMLElement>('[data-section]') ];
		const current = sections.filter(s => s.getBoundingClientRect().top <= top).pop() ?? sections[0];
		setActiveJump(current?.dataset.section ?? null);
	};

	useEffect(() => {
		contentRef.current?.scrollTo({ top: 0 });
		setActiveJump(null);
		setCondensed(false);
	}, [ tab ]);

	// Keeps the highlighted jump chip visible in its own sideways-scrolling row. This scrolls the row
	// only: scrollIntoView would also scroll the list, and cancel a jump that is under way
	useEffect(() => {
		const row = contentRef.current?.querySelector<HTMLElement>('.phone-jumps');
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
		const content = contentRef.current;
		const target = content?.querySelector<HTMLElement>(`[data-section='${key}']`);
		if (content && target) {
			// Lands the section title just under the sticky chip row
			const chips = content.querySelector<HTMLElement>('.phone-jumps')?.offsetHeight ?? 0;
			const top = content.scrollTop + target.getBoundingClientRect().top - content.getBoundingClientRect().top - chips;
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
		<section className='phone-section phone-features' data-section='features'>
			<FeaturesPanel hero={hero} sourcebooks={props.sourcebooks} onSelectFeature={f => props.showFeature(f, hero)} />
		</section>
	);

	const retinue = hasRetinue ?
		<section className='phone-section' data-section='retinue'>
			<HeaderText className='phone-section-title'>Retinue</HeaderText>
			<RetinuePanel hero={hero} sourcebooks={props.sourcebooks} onSelectMonster={props.showMonster} onSelectFollower={props.showFollower} onSelectFixture={props.showFixture} />
		</section>
		: null;

	let content: ReactNode = null;
	switch (tab) {
		case 'actions':
			content = <>{getJumps(abilityJumps)}{abilitySections}</>;
			break;
		case 'hero':
			content = <>{getJumps([ { key: 'stats', label: 'Stats' }, { key: 'skills', label: 'Skills' }, { key: 'background', label: 'Background' } ])}{details}{choices}</>;
			break;
		case 'features':
			content = features;
			break;
		case 'retinue':
			content = retinue;
			break;
	}

	const tabs: { key: PhoneTab, label: string, icon: ReactNode }[] = [
		{ key: 'actions', label: 'Actions', icon: <ThunderboltOutlined /> },
		{ key: 'hero', label: 'Hero', icon: <UserOutlined /> },
		{ key: 'features', label: 'Features', icon: <ProfileOutlined /> }
	];
	if (retinue) {
		tabs.push({ key: 'retinue', label: 'Retinue', icon: <TeamOutlined /> });
	}
	const tabBar = (
		<nav className='phone-tab-bar'>
			{
				tabs.map(t => (
					<button type='button' key={t.key} className={t.key === tab ? 'phone-tab active' : 'phone-tab'} onClick={() => setTab(t.key)}>
						{t.icon}
						<span>{t.label}</span>
					</button>
				))
			}
		</nav>
	);

	return (
		<ErrorBoundary>
			<div className={condensed ? 'phone-hero-page condensed' : 'phone-hero-page'}>
				<PhoneTopBar hero={hero} onBack={() => navigation.goToHeroList(hero.folder)} onMenu={() => setMenuOpen(true)} />
				<PhoneVitals hero={hero} onShowState={type => props.showHeroState(hero, type)} />
				<div className='phone-content' ref={contentRef} onScroll={onScroll}>
					<ErrorBoundary>{content}</ErrorBoundary>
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
