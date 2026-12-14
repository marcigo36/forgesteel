import { AppTheme } from '@/components/main/app-theme';
import { DataLoader } from '@/components/panels/data-loader/data-loader';
import { DataManagerProvider } from './contexts/data-context';
import { ErrorBoundary } from '@/components/controls/error-boundary/error-boundary';
import { HashRouter } from 'react-router';
import { Main } from '@/components/main/main.tsx';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeTheme } from '@/utils/theme';
import { registerSW } from 'virtual:pwa-register';

// FORK: sign-in gate (the indent rule is off so the gate can wrap the loader without re-indenting upstream's JSX)
/* eslint-disable @stylistic/indent */
import { TableAi } from '@/fork/ai/table-ai'; // FORK: AI agents, through Tabwire
import { TableGate } from '@/fork/components/table-gate';

import './style/index.scss';

if (window.navigator.storage && window.navigator.storage.persist) {
	window.navigator.storage
		.persist()
		.catch(() => {
			// Nothing to do here
		});
}

initializeTheme();

// Register Service Worker for PWA functionality
registerSW({
	onRegisterError: error => {
		console.error('SW registration failed: ', error);
	}
});

const root = createRoot(document.getElementById('root')!);
root.render(
	<ErrorBoundary>
		<StrictMode>
			<AppTheme>
				<TableGate>
				<DataLoader
					onComplete={data => {
						root.render(
							<ErrorBoundary>
								<StrictMode>
									<AppTheme>
										<HashRouter>
											<DataManagerProvider
												dataService={data.service}
												initialOptions={data.options}
												initialSession={data.session}
												initialHeroes={data.heroes}
												initialHomebrewSourcebooks={data.homebrewSourcebooks}
												initialBuiltInSourcebooks={data.builtInSourcebooks}
												initialHiddenSourcebookIDs={data.hiddenSourcebookIDs}
											>
												<TableAi /> {/* FORK: AI agents, through Tabwire */}
												<Main
													connectionSettings={data.connectionSettings}
													dataService={data.service}
												/>
											</DataManagerProvider>
										</HashRouter>
									</AppTheme>
								</StrictMode>
							</ErrorBoundary>
						);
					}}
				/>
				</TableGate>
			</AppTheme>
		</StrictMode>
	</ErrorBoundary>
);
