import { Routes, Route } from 'react-router-dom'
import ChatInterface from './ChatInterface'
import AIAssistant from './AIAssistant'

export default function App() {
  return (
    <Routes>
      <Route path="/chat" element={<ChatInterface />} />
      <Route path="/assistant" element={<AIAssistant />} />
      <Route path="*" element={<ChatInterface />} />
    </Routes>
  )
}
