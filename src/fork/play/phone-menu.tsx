import { Button, Divider, Drawer } from 'antd';
import { CopyOutlined, EditOutlined, HistoryOutlined, LayoutOutlined, LeftOutlined, PushpinOutlined, UploadOutlined } from '@ant-design/icons';
import { DangerButton } from '@/components/controls/danger-button/danger-button';
import { Hero } from '@/models/hero';
import { HeroLogic } from '@/logic/hero-logic';
import { HeroModalType } from '@/enums/hero-modal-type';
import { TableConfig } from '@/fork/table-config';
import { TableHistory } from '@/fork/components/table-history-window';
import { getPinnedOwner } from '@/fork/play/phone-layout';

interface Props {
	hero: Hero;
	open: boolean;
	onClose: () => void;
	onShowState: (type: HeroModalType) => void;
	onEdit: () => void;
	onCopy: () => void;
	onExport: () => void;
	onDelete: () => void;
	onFullSheet: () => void;
	onBack: () => void;
}

/**
 * Everything upstream keeps in the hero page's bars and name menu, as a sheet from the bottom of the
 * screen, where thumbs are. Delete is at the far end, away from everything else, and asks first.
 */
export const PhoneMenu = (props: Props) => {
	const run = (action: () => void) => () => {
		props.onClose();
		action();
	};

	const heroItems = [
		HeroModalType.Resources,
		HeroModalType.Vitals,
		HeroModalType.Inventory,
		HeroModalType.Projects,
		HeroModalType.Titles,
		HeroModalType.Notes,
		(HeroLogic.getConditionalFeatures(props.hero).length > 0 || HeroLogic.hasSelectableKitDamageBonuses(props.hero)) ? HeroModalType.Conditional : null,
		HeroModalType.Respite,
		HeroModalType.Customize,
		HeroModalType.Settings
	].filter(t => t !== null);

	return (
		<Drawer
			className='phone-menu'
			placement='bottom'
			open={props.open}
			onClose={props.onClose}
			closable={false}
			size='auto'
			styles={{ body: { padding: '12px 12px calc(12px + env(safe-area-inset-bottom)) 12px' }, section: { maxHeight: '92vh' } }}
		>
			<div className='phone-menu-grid'>
				{heroItems.map(t => <Button key={t} onClick={run(() => props.onShowState(t))}>{t === HeroModalType.Settings ? 'Hero Options' : t}</Button>)}
			</div>
			<Divider style={{ margin: '10px 0' }} />
			<div className='phone-menu-actions'>
				<Button type='text' icon={<EditOutlined />} onClick={run(props.onEdit)}>Edit</Button>
				<Button type='text' icon={<CopyOutlined />} onClick={run(props.onCopy)}>Copy</Button>
				{TableConfig.enabled ? <Button type='text' icon={<HistoryOutlined />} onClick={run(() => TableHistory.openHeroHistory(props.hero))}>Restore</Button> : null}
				<Button type='text' icon={<UploadOutlined />} onClick={run(props.onExport)}>Export</Button>
				<Button type='text' icon={<LayoutOutlined />} onClick={run(props.onFullSheet)}>Full sheet</Button>
				<Button type='text' icon={<LeftOutlined />} onClick={run(props.onBack)}>All heroes</Button>
			</div>
			<Divider style={{ margin: '10px 0' }} />
			{
				getPinnedOwner(props.hero.id) ?
					// Another player's hero: deleting only takes it off this list, so it needn't ask
					<Button block={true} icon={<PushpinOutlined />} onClick={run(props.onDelete)}>Unpin</Button>
					:
					<DangerButton mode='block' label='Delete hero' onConfirm={run(props.onDelete)} />
			}
		</Drawer>
	);
};
