import { type MouseEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Card, Form, Input, Typography, message } from 'antd';
import { CustomerServiceOutlined, LockOutlined, UserOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { GlassWallpaperPreset, normalizeWallpaperPreset } from '../layouts/navConfig';
import { useAuth } from '../store/auth';

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function readWallpaperPreset(): GlassWallpaperPreset {
  try {
    return normalizeWallpaperPreset(window.localStorage.getItem('lg_wallpaper'));
  } catch {
    return 'sky';
  }
}

export default function Login() {
  const { login, loading } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [wallpaper] = useState<GlassWallpaperPreset>(() => readWallpaperPreset());
  const navigate = useNavigate();

  useEffect(() => {
    const timer = window.setInterval(() => setClockTick(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  const handleCardMove = (event: MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * 100;
    const y = ((event.clientY - rect.top) / rect.height) * 100;
    event.currentTarget.style.setProperty('--mx', `${x.toFixed(1)}%`);
    event.currentTarget.style.setProperty('--my', `${y.toFixed(1)}%`);
  };

  const onFinish = async (values: { username: string; password: string }) => {
    setError(null);
    try {
      const result = await login(values.username, values.password);
      navigate('/');
      if (result.mustChangePassword) {
        message.warning(result.notice || '请先修改密码');
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const now = dayjs(clockTick);

  return (
    <div className="login-page">
      <div className={`mac-ambient-bg theme-${wallpaper}`} aria-hidden="true">
        <span className="mac-orb orb-1" />
        <span className="mac-orb orb-2" />
        <span className="mac-orb orb-3" />
      </div>
      <div className="login-lock-clock">
        <div className="login-lock-time">{now.format('HH:mm')}</div>
        <div className="login-lock-date">
          {now.month() + 1}月{now.date()}日 {WEEKDAYS[now.day()]}
        </div>
      </div>
      <Card className="login-card lg-interactive-glass" bordered={false} onMouseMove={handleCardMove}>
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <div className="login-emblem">
            <CustomerServiceOutlined />
          </div>
          <Typography.Title level={4} style={{ marginBottom: 4 }}>
            在线模拟接待训练系统
          </Typography.Title>
          <Typography.Text type="secondary">面向新入职客服的并发接待模拟训练</Typography.Text>
        </div>
        {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />}
        <Form layout="vertical" onFinish={onFinish} initialValues={{ username: 'agent', password: 'Agent@123' }}>
          <Form.Item name="username" rules={[{ required: true, message: '请输入用户名' }]}>
            <Input size="large" prefix={<UserOutlined />} placeholder="用户名" />
          </Form.Item>
          <Form.Item name="password" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password size="large" prefix={<LockOutlined />} placeholder="密码" />
          </Form.Item>
          <Button type="primary" size="large" block htmlType="submit" loading={loading}>
            登录
          </Button>
        </Form>
        <Typography.Paragraph type="secondary" style={{ marginTop: 16, marginBottom: 0, fontSize: 12, textAlign: 'center' }}>
          演示账号：管理员 admin / Admin@123；带教 leader / Leader@123；客服 agent / Agent@123
        </Typography.Paragraph>
      </Card>
    </div>
  );
}
