import { useState } from 'react'
import TodayScreen from './screens/TodayScreen'
import LogFoodScreen from './screens/LogFoodScreen'
import CameraScreen from './screens/CameraScreen'
import HistoryScreen from './screens/HistoryScreen'
import SettingsScreen from './screens/SettingsScreen'
import BottomNav from './components/BottomNav'
import { todayString } from './lib/db'

export type Screen = 'today' | 'log' | 'camera' | 'history' | 'settings'

export default function App() {
  const [screen, setScreen] = useState<Screen>('today')
  // The day being viewed and logged to. All screens share it.
  const [date, setDate] = useState<string>(() => todayString())

  function navigate(s: Screen, d?: string) {
    if (d) setDate(d)
    setScreen(s)
  }

  // The home tab always means today; a past day is reached through History.
  function navFromBar(s: Screen) {
    if (s === 'today') setDate(todayString())
    setScreen(s)
  }

  const backToDay = () => setScreen('today')

  return (
    <div className="flex flex-col h-dvh max-w-lg mx-auto relative">
      <main className="flex-1 overflow-y-auto pb-20 safe-top">
        {screen === 'today'    && <TodayScreen   date={date} navigate={navigate} />}
        {screen === 'log'      && <LogFoodScreen date={date} onDateChange={setDate} onDone={backToDay} />}
        {screen === 'camera'   && <CameraScreen  date={date} onDateChange={setDate} onDone={backToDay} />}
        {screen === 'history'  && <HistoryScreen navigate={navigate} />}
        {screen === 'settings' && <SettingsScreen />}
      </main>
      <BottomNav current={screen} navigate={navFromBar} />
    </div>
  )
}
