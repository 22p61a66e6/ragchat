import { useState, useEffect, useRef } from "react";
import {
  Send,
  MessageSquare,
  LogOut,
  Upload,
  Trash2,
  Loader2,
  FileText,
  Search,
  User,
  Menu,
  X,
  ChevronDown,
  AlertCircle,
  CheckCircle,
  Download,
  RefreshCw,
} from "lucide-react";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import {
  collection,
  doc,
  setDoc,
  getDoc,
  addDoc,
  deleteDoc,
  orderBy,
  query,
  getDocs,
} from "firebase/firestore";
import { auth, db } from "./firebaseconfig";

const API_URL = "http://localhost:8000";

export default function ChatInterface() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authMode, setAuthMode] = useState("login");
  const [authForm, setAuthForm] = useState({ email: "", password: "", name: "" });
  const [currentUser, setCurrentUser] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [uploadedDocs, setUploadedDocs] = useState([]);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isQuerying, setIsQuerying] = useState(false);
  const [currentView, setCurrentView] = useState("chat");
  const [searchTerm, setSearchTerm] = useState("");
  const [sortBy, setSortBy] = useState("date");
  const [showDropdown, setShowDropdown] = useState(false);

  const [selectedFile, setSelectedFile] = useState(null);
  const [status, setStatus] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);

  const messagesEndRef = useRef(null);
  const fileInputRef = useRef(null);

  const uniqId = () => `id-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const formatDate = (dateString) => {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
    });
  };

  const formatSize = (bytes) => {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  };

  const loadUserDocuments = async (userId) => {
    try {
      const docsRef = collection(db, "users", userId, "documents");
      const q = query(docsRef, orderBy("uploadedAt", "desc"));
      const snapshot = await getDocs(q);
      const docs = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
      setUploadedDocs(docs);
    } catch (err) {
      console.error("Error loading documents:", err);
    }
  };

  const handleAuth = async () => {
    setError("");
    setLoading(true);
    try {
      if (authMode === "login") {
        const userCredential = await signInWithEmailAndPassword(
          auth,
          authForm.email,
          authForm.password
        );
        const userDocRef = doc(db, "users", userCredential.user.uid);
        const userDoc = await getDoc(userDocRef);
        const userData = userDoc.exists() ? userDoc.data() : {};
        setCurrentUser({
          uid: userCredential.user.uid,
          email: userCredential.user.email,
          name: userData?.name || userCredential.user.email.split("@")[0],
        });
        setIsAuthenticated(true);
        await loadUserDocuments(userCredential.user.uid);
      } else {
        const userCredential = await createUserWithEmailAndPassword(
          auth,
          authForm.email,
          authForm.password
        );
        await setDoc(doc(db, "users", userCredential.user.uid), {
          name: authForm.name,
          email: authForm.email,
          createdAt: new Date().toISOString(),
        });
        setCurrentUser({
          uid: userCredential.user.uid,
          email: userCredential.user.email,
          name: authForm.name,
        });
        setIsAuthenticated(true);
      }
    } catch (err) {
      setError(err.message || "Authentication failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    await signOut(auth);
    setIsAuthenticated(false);
    setCurrentUser(null);
    setMessages([]);
    setUploadedDocs([]);
    setCurrentView("chat");
  };

  const handleSend = async () => {
    if (!input.trim()) return;
    
    const userMessage = { id: uniqId(), role: "user", content: input };
    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setIsQuerying(true);

    const loadingId = uniqId();
    setMessages((prev) => [
      ...prev,
      { id: loadingId, role: "assistant", content: "Analyzing your documents...", isLoading: true },
    ]);

    try {
      const response = await fetch(`${API_URL}/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          question: input,
          user_id: currentUser.uid,
          top_k: 5,
        }),
      });

      if (!response.ok) {
        throw new Error("Failed to get response from API");
      }

      const data = await response.json();
      
      setMessages((prev) => {
        const filtered = prev.filter((m) => m.id !== loadingId);
        return [
          ...filtered,
          {
            id: uniqId(),
            role: "assistant",
            content: data.answer,
            sources: data.sources,
            timestamp: new Date().toISOString(),
          },
        ];
      });
    } catch (err) {
      console.error("Query error:", err);
      setMessages((prev) => {
        const filtered = prev.filter((m) => m.id !== loadingId);
        return [
          ...filtered,
          {
            id: uniqId(),
            role: "assistant",
            content: "❌ Unable to connect to the backend. Please ensure the server is running at http://localhost:8000",
            isError: true,
          },
        ];
      });
    } finally {
      setIsQuerying(false);
    }
  };

  const handleFileSelect = (e) => {
    const file = e.target.files[0];
    if (file && file.type === "application/pdf") {
      setSelectedFile(file);
      setStatus("");
      setUploadProgress(0);
    } else {
      alert("Please select a valid PDF file.");
    }
  };

  const handleAddDocument = async () => {
    if (!selectedFile || !currentUser) {
      alert("Please select a file.");
      return;
    }
    
    setIsProcessing(true);
    setStatus("⏳ Uploading document...");
    setUploadProgress(25);

    try {
      const docRef = await addDoc(collection(db, "users", currentUser.uid, "documents"), {
        name: selectedFile.name,
        size: selectedFile.size,
        type: selectedFile.type,
        uploadedAt: new Date().toISOString(),
      });

      const documentId = docRef.id;
      setUploadProgress(50);

      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("user_id", currentUser.uid);
      formData.append("document_id", documentId);

      setStatus("🔄 Creating embeddings...");
      setUploadProgress(75);

      const response = await fetch(`${API_URL}/upload`, {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        throw new Error("Failed to process document");
      }

      const result = await response.json();
      setUploadProgress(100);

      setStatus(`✅ Success! Created ${result.chunks_count} searchable chunks.`);
      
      setUploadedDocs((prev) => [
        {
          id: documentId,
          name: selectedFile.name,
          size: selectedFile.size,
          type: selectedFile.type,
          uploadedAt: new Date().toISOString(),
          chunks_count: result.chunks_count,
        },
        ...prev,
      ]);

      setTimeout(() => {
        setSelectedFile(null);
        setShowUploadModal(false);
        setStatus("");
        setUploadProgress(0);
      }, 2000);

    } catch (err) {
      console.error("Error uploading document:", err);
      setStatus("❌ Failed to process document. Check backend connection.");
      setUploadProgress(0);
    } finally {
      setIsProcessing(false);
    }
  };

  const removeDoc = async (id) => {
    if (!confirm("Delete this document? This will remove it from the vector database.")) {
      return;
    }

    try {
      await fetch(`${API_URL}/documents/${currentUser.uid}/${id}`, {
        method: "DELETE",
      });

      await deleteDoc(doc(db, "users", currentUser.uid, "documents", id));
      
      setUploadedDocs((prev) => prev.filter((doc) => doc.id !== id));
    } catch (err) {
      console.error("Delete error:", err);
      alert("Failed to delete document");
    }
  };

  const filteredDocs = uploadedDocs
    .filter(doc => doc.name.toLowerCase().includes(searchTerm.toLowerCase()))
    .sort((a, b) => {
      if (sortBy === "date") return new Date(b.uploadedAt) - new Date(a.uploadedAt);
      if (sortBy === "name") return a.name.localeCompare(b.name);
      if (sortBy === "size") return b.size - a.size;
      return 0;
    });

  const clearChat = () => {
    if (confirm("Clear all messages?")) {
      setMessages([]);
    }
  };

  // LOGIN/SIGNUP UI
  if (!isAuthenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-blue-50 via-white to-purple-50 text-black p-4">
        <div className="bg-white rounded-2xl shadow-2xl p-8 w-full max-w-md border border-gray-100">
          <div className="text-center mb-6">
            <div className="bg-gradient-to-r from-blue-600 to-purple-600 w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-3">
              <MessageSquare size={32} className="text-white" />
            </div>
            <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
              RAG Chat
            </h1>
            <p className="text-sm text-gray-600 mt-2">AI-Powered Document Intelligence</p>
          </div>

          <div className="flex gap-2 mb-6 bg-gray-50 p-1 rounded-xl">
            <button
              onClick={() => setAuthMode("login")}
              className={`flex-1 py-2.5 rounded-lg font-medium transition-all ${
                authMode === "login" 
                  ? "bg-white text-blue-600 shadow-md" 
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              Login
            </button>
            <button
              onClick={() => setAuthMode("signup")}
              className={`flex-1 py-2.5 rounded-lg font-medium transition-all ${
                authMode === "signup" 
                  ? "bg-white text-blue-600 shadow-md" 
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              Sign Up
            </button>
          </div>

          {authMode === "signup" && (
            <div className="mb-4">
              <label className="block text-sm font-medium mb-2 text-gray-700">Full Name</label>
              <input
                type="text"
                value={authForm.name}
                onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                className="w-full border border-gray-300 rounded-lg px-4 py-2.5 text-black focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                placeholder="John Doe"
              />
            </div>
          )}

          <div className="mb-4">
            <label className="block text-sm font-medium mb-2 text-gray-700">Email</label>
            <input
              type="email"
              value={authForm.email}
              onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
              className="w-full border border-gray-300 rounded-lg px-4 py-2.5 text-black focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
              placeholder="you@example.com"
            />
          </div>

          <div className="mb-6">
            <label className="block text-sm font-medium mb-2 text-gray-700">Password</label>
            <input
              type="password"
              value={authForm.password}
              onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
              className="w-full border border-gray-300 rounded-lg px-4 py-2.5 text-black focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
              placeholder="••••••••"
            />
          </div>

          {error && (
            <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2">
              <AlertCircle size={18} className="text-red-600 mt-0.5 flex-shrink-0" />
              <p className="text-red-700 text-sm">{error}</p>
            </div>
          )}

          <button
            onClick={handleAuth}
            disabled={loading}
            className="w-full bg-gradient-to-r from-blue-600 to-purple-600 text-white font-semibold py-3 rounded-lg hover:from-blue-700 hover:to-purple-700 transition-all shadow-lg hover:shadow-xl disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? (
              <span className="flex items-center justify-center gap-2">
                <Loader2 className="animate-spin" size={18} />
                Processing...
              </span>
            ) : authMode === "login" ? "Log In" : "Create Account"}
          </button>
        </div>
      </div>
    );
  }

  // DASHBOARD VIEW
  if (currentView === "dashboard") {
    return (
      <div className="flex h-screen bg-gradient-to-br from-gray-50 to-blue-50 text-black">
        <div className="flex-1 flex flex-col">
          <div className="border-b border-gray-200 bg-white shadow-sm">
            <div className="px-6 py-4 flex justify-between items-center">
              <div className="flex items-center gap-3">
                <button 
                  onClick={() => setCurrentView("chat")} 
                  className="text-gray-700 hover:bg-gray-100 p-2 rounded-lg transition-colors"
                  title="Back to Chat"
                >
                  ← Back
                </button>
                <div>
                  <h1 className="text-xl font-bold text-gray-900">Document Library</h1>
                  <p className="text-sm text-gray-500">{uploadedDocs.length} document{uploadedDocs.length !== 1 ? 's' : ''}</p>
                </div>
              </div>
              <button
                onClick={() => setShowUploadModal(true)}
                className="flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-700 hover:to-purple-700 text-white rounded-lg font-medium shadow-lg hover:shadow-xl transition-all"
              >
                <Upload size={18} />
                Upload PDF
              </button>
            </div>

            <div className="px-6 pb-4 flex gap-3">
              <div className="flex-1 relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400" size={18} />
                <input
                  type="text"
                  placeholder="Search documents..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
              </div>
              <div className="relative">
                <button
                  onClick={() => setShowDropdown(!showDropdown)}
                  className="flex items-center gap-2 px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
                >
                  Sort: {sortBy === "date" ? "Date" : sortBy === "name" ? "Name" : "Size"}
                  <ChevronDown size={16} />
                </button>
                {showDropdown && (
                  <div className="absolute right-0 mt-2 w-40 bg-white border border-gray-200 rounded-lg shadow-lg z-10">
                    {["date", "name", "size"].map((option) => (
                      <button
                        key={option}
                        onClick={() => {
                          setSortBy(option);
                          setShowDropdown(false);
                        }}
                        className="w-full text-left px-4 py-2 hover:bg-gray-50 first:rounded-t-lg last:rounded-b-lg capitalize"
                      >
                        {option}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-6">
            {filteredDocs.length === 0 ? (
              <div className="h-full flex items-center justify-center">
                <div className="text-center">
                  <FileText size={64} className="mx-auto text-gray-300 mb-4" />
                  <h3 className="text-xl font-semibold text-gray-700 mb-2">
                    {searchTerm ? "No documents found" : "No documents yet"}
                  </h3>
                  <p className="text-gray-500 mb-6">
                    {searchTerm ? "Try a different search term" : "Upload your first PDF to get started"}
                  </p>
                  {!searchTerm && (
                    <button
                      onClick={() => setShowUploadModal(true)}
                      className="px-6 py-2.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
                    >
                      Upload PDF
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="bg-gradient-to-r from-blue-50 to-purple-50 border-b border-gray-200">
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">
                          <div className="flex items-center gap-2">
                            <FileText size={16} className="text-blue-600" />
                            Document Name
                          </div>
                        </th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">Type</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">Size</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">Uploaded Date</th>
                        <th className="px-6 py-4 text-left text-sm font-semibold text-gray-900">Uploaded Time</th>
                        <th className="px-6 py-4 text-center text-sm font-semibold text-gray-900">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {filteredDocs.map((docItem, index) => (
                        <tr 
                          key={docItem.id}
                          className={`hover:bg-gray-50 transition-colors ${
                            index % 2 === 0 ? 'bg-white' : 'bg-gray-50/50'
                          }`}
                        >
                          <td className="px-6 py-4">
                            <div className="flex items-center gap-3">
                              <div className="bg-red-100 rounded-lg p-2 flex-shrink-0">
                                <FileText size={18} className="text-red-600" />
                              </div>
                              <span className="font-medium text-gray-900 truncate max-w-md" title={docItem.name}>
                                {docItem.name}
                              </span>
                            </div>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-600">
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-red-100 text-red-700 font-medium text-xs">
                              PDF
                            </span>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-600">
                            {formatSize(docItem.size)}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-600">
                            {new Date(docItem.uploadedAt).toLocaleDateString('en-US', {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric'
                            })}
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-600">
                            {new Date(docItem.uploadedAt).toLocaleTimeString('en-US', {
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: true
                            })}
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex items-center justify-center gap-2">
                              <button
                                onClick={() => removeDoc(docItem.id)}
                                className="text-gray-400 hover:text-red-600 p-2 rounded-lg hover:bg-red-50 transition-colors"
                                title="Delete document"
                              >
                                <Trash2 size={18} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>

        {showUploadModal && (
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="bg-white p-6 rounded-2xl w-full max-w-md shadow-2xl">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-xl font-bold text-gray-900">Upload PDF</h2>
                <button
                  onClick={() => {
                    if (!isProcessing) {
                      setShowUploadModal(false);
                      setSelectedFile(null);
                      setStatus("");
                      setUploadProgress(0);
                    }
                  }}
                  disabled={isProcessing}
                  className="text-gray-400 hover:text-gray-600 disabled:opacity-50"
                >
                  <X size={24} />
                </button>
              </div>

              <p className="text-sm text-gray-600 mb-4">
                Your PDF will be processed and converted to vectors for semantic search.
              </p>

              <div
                onClick={() => !isProcessing && fileInputRef.current?.click()}
                className="border-2 border-dashed border-gray-300 rounded-xl p-8 text-center cursor-pointer hover:border-blue-500 hover:bg-blue-50 transition-all mb-4"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf"
                  onChange={handleFileSelect}
                  disabled={isProcessing}
                  className="hidden"
                />
                <Upload size={40} className="mx-auto text-gray-400 mb-3" />
                <p className="text-sm font-medium text-gray-700">
                  {selectedFile ? selectedFile.name : "Click to select PDF"}
                </p>
                <p className="text-xs text-gray-500 mt-1">
                  {selectedFile ? formatSize(selectedFile.size) : "Maximum 50MB"}
                </p>
              </div>

              {uploadProgress > 0 && uploadProgress < 100 && (
                <div className="mb-4">
                  <div className="w-full bg-gray-200 rounded-full h-2">
                    <div
                      className="bg-gradient-to-r from-blue-600 to-purple-600 h-2 rounded-full transition-all duration-300"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {status && (
                <div className={`mb-4 p-3 rounded-lg flex items-start gap-2 ${
                  status.includes("✅") ? "bg-green-50 border border-green-200" :
                  status.includes("❌") ? "bg-red-50 border border-red-200" :
                  "bg-blue-50 border border-blue-200"
                }`}>
                  {status.includes("✅") && <CheckCircle size={18} className="text-green-600 mt-0.5 flex-shrink-0" />}
                  {status.includes("❌") && <AlertCircle size={18} className="text-red-600 mt-0.5 flex-shrink-0" />}
                  {!status.includes("✅") && !status.includes("❌") && <Loader2 size={18} className="text-blue-600 mt-0.5 flex-shrink-0 animate-spin" />}
                  <p className="text-sm font-medium">{status}</p>
                </div>
              )}

              <div className="flex gap-3">
                <button 
                  onClick={handleAddDocument} 
                  disabled={isProcessing || !selectedFile}
                  className="bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-lg px-4 py-2.5 flex-1 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 font-medium hover:from-blue-700 hover:to-purple-700 transition-all"
                >
                  {isProcessing && <Loader2 className="animate-spin" size={16} />}
                  {isProcessing ? "Processing..." : "Upload & Process"}
                </button>
                <button 
                  onClick={() => {
                    setShowUploadModal(false);
                    setSelectedFile(null);
                    setStatus("");
                    setUploadProgress(0);
                  }} 
                  disabled={isProcessing}
                  className="bg-gray-100 text-gray-700 rounded-lg px-4 py-2.5 flex-1 hover:bg-gray-200 transition-colors disabled:opacity-50 font-medium"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // MAIN CHAT UI
  return (
    <div className="flex h-screen bg-gradient-to-br from-gray-50 to-blue-50 text-black">
      {/* Sidebar */}
      <div className={`${sidebarOpen ? "w-72" : "w-0"} bg-white border-r border-gray-200 flex flex-col transition-all duration-300 overflow-hidden shadow-lg`}>
        <div className="p-4 border-b border-gray-200">
          <button
            onClick={() => setCurrentView("dashboard")}
            className="w-full overflow-hidden rounded-lg hover:opacity-90 transition-opacity"
          >
            <img 
              src="logo.png" 
              alt="View Library" 
              className="w-full h-auto object-contain"
              onError={(e) => {
                e.target.style.display = 'none';
              }}
            />
          </button>
        </div>

        <div className="flex-1 p-4">
          <button
            onClick={() => setCurrentView("dashboard")}
            className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-gradient-to-r from-green-600 to-teal-600 hover:from-green-700 hover:to-teal-700 rounded-lg text-white font-medium shadow-lg hover:shadow-xl transition-all"
          >
            <FileText size={18} />
            Document Details
          </button>
        </div>

        <div className="border-t border-gray-200 p-4">
          {currentUser && (
            <div className="mb-3 p-3 bg-gray-50 rounded-lg">
              <div className="flex items-center gap-3 mb-2">
                <div className="w-10 h-10 bg-gradient-to-r from-blue-600 to-purple-600 rounded-full flex items-center justify-center">
                  <User size={20} className="text-white" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-gray-900 truncate">{currentUser.name}</p>
                  <p className="text-xs text-gray-500 truncate">{currentUser.email}</p>
                </div>
              </div>
            </div>
          )}
          <button 
            onClick={handleLogout} 
            className="w-full flex items-center justify-center gap-2 text-red-600 hover:bg-red-50 py-2.5 rounded-lg font-medium transition-colors"
          >
            <LogOut size={18} /> 
            Logout
          </button>
        </div>
      </div>

      {/* Chat Section */}
      <div className="flex-1 flex flex-col">
        <div className="border-b border-gray-200 bg-white shadow-sm">
          <div className="px-6 py-4 flex justify-between items-center">
            <div className="flex items-center gap-3">
              <button 
                onClick={() => setSidebarOpen(!sidebarOpen)} 
                className="text-gray-700 hover:bg-gray-100 p-2 rounded-lg transition-colors"
              >
                <Menu size={22} />
              </button>
              <div>
                <h1 className="text-lg font-bold text-gray-900">AI Assistant</h1>
                <p className="text-xs text-gray-500">Powered by RAG Technology</p>
              </div>
            </div>
            {messages.length > 0 && (
              <button
                onClick={clearChat}
                className="flex items-center gap-2 px-3 py-2 text-gray-600 hover:bg-gray-100 rounded-lg transition-colors text-sm"
              >
                <RefreshCw size={16} />
                Clear Chat
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          <div className="max-w-4xl mx-auto">
            {messages.map((msg) => (
              <div key={msg.id} className={`mb-6 flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                <div className={`flex gap-3 max-w-3xl ${msg.role === "user" ? "flex-row-reverse" : "flex-row"}`}>
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${
                    msg.role === "user" 
                      ? "bg-gradient-to-r from-blue-600 to-purple-600" 
                      : "bg-gray-200"
                  }`}>
                    {msg.role === "user" ? (
                      <User size={18} className="text-white" />
                    ) : (
                      <MessageSquare size={18} className="text-gray-700" />
                    )}
                  </div>
                  <div
                    className={`px-5 py-3 rounded-2xl ${
                      msg.role === "user" 
                        ? "bg-gradient-to-r from-blue-600 to-purple-600 text-white" 
                        : msg.isError
                        ? "bg-red-50 border border-red-200 text-red-900"
                        : "bg-white border border-gray-200 text-gray-900 shadow-sm"
                    }`}
                  >
                    {msg.isLoading && (
                      <div className="flex items-center gap-2">
                        <Loader2 className="animate-spin" size={16} />
                        <span className="text-sm">{msg.content}</span>
                      </div>
                    )}
                    {!msg.isLoading && (
                      <>
                        <div className="whitespace-pre-wrap leading-relaxed">{msg.content}</div>
                        {msg.sources && msg.sources.length > 0 && (
                          <div className="mt-3 pt-3 border-t border-gray-200">
                            <p className="text-xs font-semibold text-gray-700 mb-2 flex items-center gap-1">
                              <FileText size={14} />
                              Sources ({msg.sources.length})
                            </p>
                            <div className="space-y-1.5">
                              {msg.sources.map((source, idx) => (
                                <div 
                                  key={idx} 
                                  className="text-xs bg-gray-50 px-3 py-2 rounded-lg flex items-start gap-2"
                                >
                                  <span className="text-gray-500 font-medium">{idx + 1}.</span>
                                  <span className="text-gray-700">{source.filename}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        {msg.timestamp && (
                          <p className="text-xs text-gray-500 mt-2">{formatDate(msg.timestamp)}</p>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>
        </div>

        <div className="border-t border-gray-200 bg-white shadow-lg">
          <div className="px-6 py-4">
            {uploadedDocs.length === 0 && (
              <div className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2">
                <AlertCircle size={18} className="text-amber-600 mt-0.5 flex-shrink-0" />
                <p className="text-sm text-amber-800">
                  <strong>No documents uploaded yet.</strong> Go to Dashboard to upload PDFs before asking questions.
                </p>
              </div>
            )}
            <div className="flex items-end gap-3">
              <div className="flex-1">
                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyPress={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  placeholder={uploadedDocs.length === 0 ? "Upload documents first..." : "Ask a question about your documents..."}
                  rows="2"
                  disabled={isQuerying || uploadedDocs.length === 0}
                  className="w-full border border-gray-300 rounded-xl px-4 py-3 resize-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all disabled:bg-gray-100 disabled:cursor-not-allowed"
                />
                <p className="text-xs text-gray-500 mt-1.5 ml-1">
                  Press Enter to send, Shift+Enter for new line
                </p>
              </div>
              <button 
                onClick={handleSend} 
                disabled={isQuerying || !input.trim() || uploadedDocs.length === 0}
                className="bg-gradient-to-r from-blue-600 to-purple-600 text-white rounded-xl px-6 py-3 hover:from-blue-700 hover:to-purple-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg hover:shadow-xl h-fit flex items-center gap-2 font-medium"
              >
                {isQuerying ? (
                  <>
                    <Loader2 className="animate-spin" size={20} />
                    <span className="hidden sm:inline">Searching...</span>
                  </>
                ) : (
                  <>
                    <Send size={20} />
                    <span className="hidden sm:inline">Send</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}