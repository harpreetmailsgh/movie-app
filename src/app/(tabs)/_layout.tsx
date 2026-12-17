import React from 'react';
import type { ColorValue } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Tabs, router } from 'expo-router';
import GlossTabBar from '../../components/GlossTabBar';

type IconName = React.ComponentProps<typeof MaterialCommunityIcons>['name'];

// Cinema-style line icons (Harpreet's pick, Dec 17). Colour comes from the
// tab bar: #F09595 on the selected tab's red pill, grey otherwise.
function tabIcon(name: IconName) {
  function TabIcon({ color }: { color: ColorValue }) {
    return <MaterialCommunityIcons name={name} size={24} color={color} />;
  }
  return TabIcon;
}

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        headerStyle: { backgroundColor: '#000' },
        headerTintColor: '#fff',
        headerTitleStyle: { fontWeight: '700' },
        tabBarStyle: { backgroundColor: '#000', borderTopColor: '#222' },
        tabBarActiveTintColor: '#F09595',
        tabBarInactiveTintColor: '#B3B3B3',
      }}
      tabBar={(props) => <GlossTabBar {...props} />}
    >
      <Tabs.Screen
        name="index"
        options={{ title: 'Watchlist', tabBarIcon: tabIcon('movie-open-outline') }}
      />
      <Tabs.Screen
        name="discover"
        options={{ title: 'Discover', tabBarIcon: tabIcon('creation') }}
      />
      <Tabs.Screen
        name="add"
        options={{
          title: 'Add Movie',
          tabBarIcon: tabIcon('clipboard-plus-outline'),
        }}
        listeners={{
          tabPress: (e) => {
            e.preventDefault();
            router.push('/import');
          },
        }}
      />
      <Tabs.Screen
        name="seen"
        options={{ title: 'Seen', tabBarIcon: tabIcon('ticket-outline') }}
      />
      <Tabs.Screen
        name="settings"
        options={{ title: 'Settings', tabBarIcon: tabIcon('tune-variant') }}
      />
    </Tabs>
  );
}
