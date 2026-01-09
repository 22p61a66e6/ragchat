import React, { useState, useRef, useEffect } from 'react';
import {
  Send, Bot, User, Copy, Trash2,
  ThumbsUp, ThumbsDown, RefreshCw,
  Edit2, Check, X
} from 'lucide-react';

export default function AIAssistant() {
  const [message, setMessage] = useState('');
  const [messages, setMessages] = useState([]);
  const [isTyping, setIsTyping] = useState(false);
  const [editingIndex, setEditingIndex] = useState(null);
  const [editedText, setEditedText] = useState('');
  const [copiedIndex, setCopiedIndex] = useState(null);

  const messagesEndRef = useRef(null);
  const textareaRef = useRef(null);

  const API_URL = 'http://localhost:8000/query';
  const USER_ID = 'anonymous'; // Search all collections regardless of user

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isTyping]);

  const formatTime = () =>
    new Date().toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });

  // 🔥 BACKEND CALL
  const getAIResponse = async (question, conversationHistory) => {
    // Check for simple greetings/conversational queries
    const lowerQuestion = question.toLowerCase().trim();
    const greetings = ['hi', 'hello', 'hey', 'good morning', 'good afternoon', 'good evening'];
    const goodbyes = ['bye', 'goodbye', 'see you', 'take care'];
    const thanks = ['thanks', 'thank you', 'thx', 'ty'];
    const identity = ['who are you', 'what are you', 'your name'];
    
    // Handle simple conversational queries directly
    if (greetings.some(g => lowerQuestion === g || lowerQuestion.startsWith(g + ' '))) {
      return {
        answer: "Hello! I'm your VBIT AI Assistant. How can I help you today?",
        sources: [],
        has_sources: false,
      };
    }
    
    if (goodbyes.some(g => lowerQuestion === g || lowerQuestion.includes(g))) {
      return {
        answer: "Goodbye! Feel free to return if you have more questions.",
        sources: [],
        has_sources: false,
      };
    }
    
    if (thanks.some(t => lowerQuestion === t || lowerQuestion.startsWith(t))) {
      return {
        answer: "You're welcome! Happy to help!",
        sources: [],
        has_sources: false,
      };
    }
    
    if (identity.some(i => lowerQuestion.includes(i))) {
      return {
        answer: "I'm an AI Assistant for VBIT, here to answer your questions based on the knowledge base. Ask me anything about VBIT!",
        sources: [],
        has_sources: false,
      };
    }

    try {
      const response = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question,
          user_id: USER_ID,
          top_k: 5,
          conversation_history: conversationHistory,
        }),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      return await response.json();
    } catch (err) {
      console.error('Backend error:', err);
      return {
        answer: `⚠️ Backend not reachable. Please ensure:\n1. Backend is running: python ai_assistant_backend.py\n2. Server is on port 8000\n3. No CORS issues\n\nError: ${err.message}`,
        sources: [],
        has_sources: false,
      };
    }
  };

  const handleSend = async () => {
    if (!message.trim() || isTyping) return;

    const userMessage = {
      id: crypto.randomUUID(),
      text: message,
      sender: 'user',
      timestamp: formatTime(),
      feedback: null,
    };

    const historyForAPI = [...messages]
      .filter(m => m.sender !== 'system')
      .slice(-4)
      .map(m => ({
        role: m.sender === 'user' ? 'user' : 'assistant',
        content: m.text,
      }));

    setMessages(prev => [...prev, userMessage]);
    const questionToSend = message;
    setMessage('');
    setIsTyping(true);

    const ai = await getAIResponse(questionToSend, historyForAPI);

    const aiMessage = {
      id: crypto.randomUUID(),
      text: ai.answer,
      sender: 'ai',
      timestamp: formatTime(),
      feedback: null,
      sources: ai.sources || [],
      corrected_question: ai.corrected_question,
      has_sources: ai.has_sources,
    };

    setMessages(prev => [...prev, aiMessage]);
    setIsTyping(false);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleClearChat = () => {
    if (window.confirm('Clear all messages?')) {
      setMessages([]);
    }
  };

  const handleCopyAnswer = (text, index) => {
    navigator.clipboard.writeText(text);
    setCopiedIndex(index);
    setTimeout(() => setCopiedIndex(null), 1500);
  };

  const handleFeedback = (index, type) => {
    setMessages(prev =>
      prev.map((m, i) => (i === index ? { ...m, feedback: type } : m))
    );
  };

  const handleRegenerateAnswer = async (index) => {
    const userMsg = messages[index - 1];
    if (!userMsg) return;

    setIsTyping(true);

    const history = messages
      .filter(m => m.sender !== 'system')
      .slice(0, index - 1)
      .slice(-4)
      .map(m => ({
        role: m.sender === 'user' ? 'user' : 'assistant',
        content: m.text,
      }));

    const ai = await getAIResponse(userMsg.text, history);

    setMessages(prev =>
      prev.map((m, i) =>
        i === index
          ? { 
              ...m, 
              text: ai.answer, 
              timestamp: formatTime(), 
              feedback: null,
              sources: ai.sources || []
            }
          : m
      )
    );

    setIsTyping(false);
  };

  const handleStartEdit = (index, text) => {
    setEditingIndex(index);
    setEditedText(text);
  };

  const handleSaveEdit = async (index) => {
    if (!editedText.trim()) return;

    const updated = editedText;
    setEditingIndex(null);
    setEditedText('');

    setMessages(prev =>
      prev.map((m, i) =>
        i === index ? { ...m, text: updated, timestamp: formatTime() } : m
      )
    );

    if (messages[index].sender === 'user') {
      setIsTyping(true);
      
      const history = messages
        .filter(m => m.sender !== 'system')
        .slice(0, index)
        .slice(-4)
        .map(m => ({
          role: m.sender === 'user' ? 'user' : 'assistant',
          content: m.text,
        }));

      const ai = await getAIResponse(updated, history);

      const aiMessage = {
        id: crypto.randomUUID(),
        text: ai.answer,
        sender: 'ai',
        timestamp: formatTime(),
        feedback: null,
        sources: ai.sources || [],
        corrected_question: ai.corrected_question,
      };

      setMessages(prev => [...prev, aiMessage]);
      setIsTyping(false);
    }
  };

  const handleCancelEdit = () => {
    setEditingIndex(null);
    setEditedText('');
  };

  return (
    <div className="flex flex-col h-screen bg-gradient-to-br from-blue-50 via-purple-50 to-pink-50">
      {/* HEADER */}
      <header className="bg-white/80 backdrop-blur-sm border-b px-6 py-4 flex justify-between items-center shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-lg flex items-center justify-center">
            <Bot size={24} className="text-white" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-gray-800">AI Assistant</h1>
            <p className="text-xs text-gray-500">VBIT Knowledge Base</p>
          </div>
        </div>
        {messages.length > 0 && (
          <button 
            onClick={handleClearChat} 
            className="flex items-center gap-2 px-4 py-2 text-red-600 hover:bg-red-50 rounded-lg transition-all border border-red-200"
          >
            <Trash2 size={18} /> 
            <span className="text-sm font-medium">Clear</span>
          </button>
        )}
      </header>

      {/* CHAT AREA */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        <div className="max-w-4xl mx-auto space-y-6">
          {messages.length === 0 ? (
            <div className="text-center text-gray-400 mt-20">
              <Bot size={64} className="mx-auto mb-4 text-gray-300" />
              <p className="text-lg font-medium">Start a conversation</p>
              <p className="text-sm mt-2">Ask me anything!!</p>
            </div>
          ) : (
            messages.map((msg, idx) => (
              <div 
                key={msg.id} 
                className={`flex gap-3 ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {msg.sender === 'ai' && (
                  <div className="w-8 h-8 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-full flex items-center justify-center flex-shrink-0">
                    <Bot size={18} className="text-white" />
                  </div>
                )}

                <div className={`flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'} max-w-2xl`}>
                  {editingIndex === idx ? (
                    <div className="w-full">
                      <textarea
                        value={editedText}
                        onChange={(e) => setEditedText(e.target.value)}
                        className="w-full px-4 py-3 border-2 border-indigo-500 rounded-xl resize-none focus:outline-none bg-white text-gray-900"
                        style={{ color: '#111827' }}
                        rows="3"
                        autoFocus
                      />
                      <div className="flex gap-2 mt-2">
                        <button
                          onClick={() => handleSaveEdit(idx)}
                          className="flex items-center gap-1 px-3 py-1 bg-green-500 text-white rounded-lg hover:bg-green-600 text-sm"
                        >
                          <Check size={14} /> Save
                        </button>
                        <button
                          onClick={handleCancelEdit}
                          className="flex items-center gap-1 px-3 py-1 bg-gray-500 text-white rounded-lg hover:bg-gray-600 text-sm"
                        >
                          <X size={14} /> Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className={`px-4 py-3 rounded-2xl shadow-md ${
                        msg.sender === 'user'
                          ? 'bg-blue-700 text-whiterounded-br-sm border border-gray-200'
                          : 'bg-white text-gray-800 border border-gray-100 rounded-bl-sm'
                      }`}>
                        {/* Typo correction badge */}
                        {msg.corrected_question && msg.sender === 'ai' && (
                          <div className="text-xs bg-yellow-100 text-yellow-800 px-2 py-1 rounded mb-2 inline-block">
                            ✏️ Auto-corrected typos
                          </div>
                        )}
                        
                        <p className="whitespace-pre-wrap">{msg.text}</p>

                        
                      </div>

                      <div className="flex items-center gap-2 mt-2">
                        <span className="text-xs text-gray-400">{msg.timestamp}</span>

                        {msg.sender === 'user' && (
                          <button
                            onClick={() => handleStartEdit(idx, msg.text)}
                            className="p-1 hover:bg-gray-200 rounded"
                            title="Edit"
                          >
                            <Edit2 size={14} className="text-gray-500" />
                          </button>
                        )}

                        {msg.sender === 'ai' && (
                          <div className="flex gap-1">
                            <button
                              onClick={() => handleCopyAnswer(msg.text, idx)}
                              className="p-1 hover:bg-gray-200 rounded"
                              title="Copy"
                            >
                              {copiedIndex === idx ? (
                                <Check size={14} className="text-green-500" />
                              ) : (
                                <Copy size={14} className="text-gray-500" />
                              )}
                            </button>
                            <button
                              onClick={() => handleRegenerateAnswer(idx)}
                              disabled={isTyping}
                              className="p-1 hover:bg-gray-200 rounded disabled:opacity-50"
                              title="Regenerate"
                            >
                              <RefreshCw size={14} className="text-gray-500" />
                            </button>
                            <button
                              onClick={() => handleFeedback(idx, 'up')}
                              className={`p-1 hover:bg-gray-200 rounded ${
                                msg.feedback === 'up' ? 'bg-green-100' : ''
                              }`}
                              title="Good"
                            >
                              <ThumbsUp size={14} className={msg.feedback === 'up' ? 'text-green-600' : 'text-gray-500'} />
                            </button>
                            <button
                              onClick={() => handleFeedback(idx, 'down')}
                              className={`p-1 hover:bg-gray-200 rounded ${
                                msg.feedback === 'down' ? 'bg-red-100' : ''
                              }`}
                              title="Bad"
                            >
                              <ThumbsDown size={14} className={msg.feedback === 'down' ? 'text-red-600' : 'text-gray-500'} />
                            </button>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>

                {msg.sender === 'user' && (
                  <div className="w-8 h-8 bg-gradient-to-br from-blue-500 to-blue-600 rounded-full flex items-center justify-center flex-shrink-0">
                    <User size={18} className="text-white" />
                  </div>
                )}
              </div>
            ))
          )}

          {/* TYPING INDICATOR */}
          {isTyping && (
            <div className="flex gap-3">
              <div className="w-8 h-8 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-full flex items-center justify-center">
                <Bot size={18} className="text-white" />
              </div>
              <div className="bg-white rounded-2xl rounded-bl-sm px-4 py-3 shadow-md border border-gray-100">
                <div className="flex gap-1">
                  <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }}></div>
                  <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }}></div>
                  <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }}></div>
                </div>
              </div>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* INPUT AREA */}
      <div className="bg-white/80 backdrop-blur-sm border-t px-6 py-4 shadow-lg">
        <div className="max-w-4xl mx-auto flex gap-3 items-end">
          <div className="flex-1">
            <textarea
              ref={textareaRef}
              value={message}
              onChange={e => setMessage(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask about VBIT..."
              className="w-full border border-gray-300 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none text-gray-900"
              style={{ color: '#111827' }}
              rows={2}
              disabled={isTyping}
            />
            <p className="text-xs text-gray-400 mt-1 px-1">
              Press Enter to send, Shift+Enter for new line
            </p>
          </div>
          <button
            onClick={handleSend}
            disabled={!message.trim() || isTyping}
            className="bg-gradient-to-r from-indigo-500 to-indigo-600 hover:from-indigo-600 hover:to-indigo-700 text-white px-6 py-3 rounded-xl flex items-center gap-2 shadow-md hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed transition-all transform hover:scale-105 active:scale-95"
          >
            <Send size={18} />
            <span className="font-medium">Send</span>
          </button>
        </div>
      </div>
    </div>
  );
}