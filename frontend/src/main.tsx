import React from 'react';
import ReactDOM from 'react-dom/client';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'antd/dist/reset.css';
import App from './App';
import './styles.css';
import './liquid-glass.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: '#007aff',
          colorInfo: '#007aff',
          colorSuccess: '#34c759',
          colorWarning: '#ff9500',
          colorError: '#ff3b30',
          colorLink: '#007aff',
          colorBgLayout: 'transparent',
          colorBgContainer: 'rgba(255, 255, 255, 0.72)',
          colorBgElevated: 'rgba(255, 255, 255, 0.86)',
          colorBorder: 'rgba(15, 23, 42, 0.09)',
          colorBorderSecondary: 'rgba(15, 23, 42, 0.06)',
          colorText: '#1d1d1f',
          colorTextSecondary: '#6e6e73',
          colorTextTertiary: '#86868b',
          borderRadius: 12,
          borderRadiusLG: 18,
          borderRadiusSM: 8,
          controlHeight: 36,
          fontSize: 14,
          boxShadowTertiary:
            'inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 8px 24px -6px rgba(15, 35, 75, 0.08)',
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "HarmonyOS Sans SC", "Microsoft YaHei", sans-serif',
        },
        components: {
          Layout: { headerBg: 'transparent', bodyBg: 'transparent', headerHeight: 54, headerPadding: '0 20px' },
          Menu: {
            horizontalItemSelectedColor: '#007aff',
            horizontalItemHoverColor: '#007aff',
            horizontalLineHeight: '40px',
            itemColor: '#3a3a3c',
            itemSelectedBg: 'rgba(255, 255, 255, 0.88)',
            itemSelectedColor: '#007aff',
            itemHoverBg: 'rgba(255, 255, 255, 0.52)',
            itemBorderRadius: 999,
            activeBarHeight: 0,
          },
          Card: { borderRadiusLG: 20, headerFontSize: 15, colorBgContainer: 'transparent' },
          Table: {
            colorBgContainer: 'transparent',
            headerBg: 'rgba(248, 250, 255, 0.62)',
            headerColor: '#48484a',
            headerSplitColor: 'rgba(15, 23, 42, 0.05)',
            rowHoverBg: 'rgba(0, 122, 255, 0.06)',
            borderColor: 'rgba(15, 23, 42, 0.06)',
            cellPaddingBlock: 12,
          },
          Button: {
            borderRadius: 12,
            primaryShadow: '0 6px 18px rgba(0, 122, 255, 0.28)',
            fontWeight: 500,
          },
          Tabs: { inkBarColor: '#007aff', itemSelectedColor: '#007aff', itemHoverColor: '#007aff' },
          Segmented: {
            borderRadius: 999,
            borderRadiusSM: 999,
            itemSelectedColor: '#1d1d1f',
            trackBg: 'rgba(118, 128, 152, 0.12)',
          },
          Modal: {
            borderRadiusLG: 22,
            contentBg: 'rgba(255, 255, 255, 0.84)',
            headerBg: 'transparent',
          },
          Drawer: { colorBgElevated: 'rgba(255, 255, 255, 0.84)' },
          Tag: { defaultBg: 'rgba(118, 128, 152, 0.10)', defaultColor: '#3a3a3c', borderRadiusSM: 999 },
        },
      }}
    >
      <App />
    </ConfigProvider>
  </React.StrictMode>
);
