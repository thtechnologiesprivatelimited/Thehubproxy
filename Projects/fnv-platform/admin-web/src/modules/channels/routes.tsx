import type { RouteObject } from 'react-router-dom'
import ChannelsPage from './pages/ChannelsPage'
import ChannelStoresPage from './pages/ChannelStoresPage'
import ChannelArticlesPage from './pages/ChannelArticlesPage'
import ImportFormatPage from './pages/ImportFormatPage'

export const channelsRoutes: RouteObject[] = [
  { path: 'channels', element: <ChannelsPage /> },
  { path: 'channels/:id', element: <ChannelStoresPage /> },
  { path: 'channels/:id/articles', element: <ChannelArticlesPage /> },
  { path: 'channels/:id/format', element: <ImportFormatPage /> },
]
