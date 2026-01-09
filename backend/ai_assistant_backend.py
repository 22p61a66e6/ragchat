from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import List, Optional
import chromadb
from sentence_transformers import SentenceTransformer
from groq import Groq
import os, re, uuid, logging
from functools import lru_cache
from dotenv import load_dotenv

# =========================
# INITIALIZATION
# =========================
load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)

# Configuration
SIMILARITY_THRESHOLD = float(os.getenv("SIMILARITY_THRESHOLD", "0.1"))
MAX_CONTEXT_CHARS = 4000
TOP_K_MULTIPLIER = 3  # Retrieve more chunks initially for better filtering

# Initialize models and clients
embedding_model = SentenceTransformer("all-MiniLM-L6-v2")
groq_client = Groq(api_key=os.getenv("GROQ_API_KEY"))
chroma_client = chromadb.PersistentClient(path="./vbit_data")

app = FastAPI(
    title="ChromaDB Query Assistant",
    description="RAG chatbot that answers only from stored ChromaDB documents"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# =========================
# PYDANTIC MODELS
# =========================
class Message(BaseModel):
    role: str
    content: str

class QueryRequest(BaseModel):
    question: str = Field(..., min_length=1, description="User's question")
    user_id: str = Field(..., description="Unique user identifier")
    top_k: int = Field(default=5, ge=1, le=20, description="Number of top chunks to use")
    conversation_history: Optional[List[Message]] = Field(default=[], description="Previous conversation messages")

class SourceInfo(BaseModel):
    filename: str
    chunk_index: int
    relevance_score: float
    preview: str

class QueryResponse(BaseModel):
    answer: str
    sources: List[SourceInfo]
    has_sources: bool
    corrected_question: Optional[str]
    request_id: str
    metadata: dict

# =========================
# VALIDATION
# =========================
def validate_user_id(user_id: str) -> None:
    """Validate user_id format to prevent injection attacks"""
    if not re.match(r"^[a-zA-Z0-9_-]{3,50}$", user_id):
        raise HTTPException(
            status_code=400,
            detail="Invalid user_id format. Use alphanumeric, underscore, or hyphen (3-50 chars)"
        )

# =========================
# TYPO CORRECTION
# =========================
@lru_cache(maxsize=1)
def get_typo_corrections():
    """Load common typo corrections for domain-specific terms"""
    return {
        "vbit": ["vbi", "vbti", "vit", "vbitt"],
        "hyderabad": ["hydrabad", "hyd", "hyderabd"],
        "admission": ["admision", "addmission", "admisson"],
        "fees": ["fee", "fess", "feess"],
        "placement": ["placment", "placemnt", "placements"],
        "hostel": ["hostle", "hostl", "hostell"],
        "syllabus": ["sylabus", "syllbus", "silabus"],
        "engineering": ["enginering", "engeering", "enginerring"],
        "scholarship": ["scholership", "schoolarship"],
        "department": ["deparment", "departmnt"],
        "faculty": ["facuty", "faculity"],
        "laboratory": ["laborotary", "labratory"],
        "infrastructure": ["infrastucture", "infrastracture"],
    }

def correct_question(question: str) -> tuple[str, List[str]]:
    """
    Correct common typos in the question
    Returns: (corrected_question, list_of_corrections)
    """
    q_lower = question.lower()
    corrections = []
    
    for correct_word, typo_variants in get_typo_corrections().items():
        for typo in typo_variants:
            # Use word boundary matching to avoid partial replacements
            pattern = r'\b' + re.escape(typo) + r'\b'
            if re.search(pattern, q_lower):
                q_lower = re.sub(pattern, correct_word, q_lower)
                corrections.append(f"{typo}→{correct_word}")
    
    # Preserve original casing for first character if possible
    if corrections and question:
        if question[0].isupper():
            q_lower = q_lower[0].upper() + q_lower[1:]
    
    return q_lower if corrections else question, corrections

# =========================
# EMBEDDING CACHE
# =========================
@lru_cache(maxsize=1000)
def embed_query(query: str) -> List[float]:
    """
    Generate embedding for query with caching
    Cache improves performance for repeated queries
    """
    return embedding_model.encode([query], show_progress_bar=False)[0].tolist()

# =========================
# CONTEXT CONSTRUCTION
# =========================
def build_context(scored_chunks: List[tuple], top_k: int, max_chars: int) -> str:
    """
    Build context string from top scored chunks
    """
    context_parts = []
    total_chars = 0
    
    for idx, (doc, meta, score) in enumerate(scored_chunks[:top_k]):
        chunk_text = f"[Source {idx+1} - {meta.get('filename', 'unknown')}]\n{doc}"
        
        if total_chars + len(chunk_text) > max_chars:
            # Truncate if exceeding max chars
            remaining = max_chars - total_chars
            if remaining > 100:  # Only add if meaningful space left
                context_parts.append(chunk_text[:remaining] + "...")
            break
        
        context_parts.append(chunk_text)
        total_chars += len(chunk_text)
    
    return "\n\n---\n\n".join(context_parts)

# =========================
# LLM PROMPTING
# =========================
def create_llm_messages(
    context: str,
    question: str,
    conversation_history: List[Message]
) -> List[dict]:
    """
    Create message list for LLM with system prompt, history, and current query
    """
    messages = [
        {
            "role": "system",
            "content": (
                "You are a knowledgeable AI assistant that answers questions based STRICTLY on the provided context. "
                "Your responses must be:\n"
                "1. Based ONLY on information found in the given context\n"
                "2. Accurate and factual - do not make assumptions or add external knowledge\n"
                "3. Clear and concise\n"
                "4. If the context doesn't contain the answer, explicitly state: "
                "\"I don't have enough information in my knowledge base to answer this question.\"\n\n"
                "CRITICAL: Never generate answers from your general knowledge. "
                "Only use the context provided in each query."
            ),
        }
    ]
    
    # Add recent conversation history (last 4 exchanges for context)
    for msg in conversation_history[-4:]:
        messages.append({"role": msg.role, "content": msg.content})
    
    # Add current query with context
    messages.append({
        "role": "user",
        "content": f"Context from knowledge base:\n{context}\n\nQuestion: {question}"
    })
    
    return messages

def generate_answer(messages: List[dict]) -> str:
    """
    Generate answer using Groq LLM
    """
    try:
        chat_completion = groq_client.chat.completions.create(
            model="llama-3.1-8b-instant",
            messages=messages,
            temperature=0.2,  # Low temperature for factual responses
            max_tokens=400,
            top_p=0.9,
        )
        
        return chat_completion.choices[0].message.content.strip()
    
    except Exception as e:
        logger.error(f"LLM generation error: {e}")
        raise HTTPException(
            status_code=500,
            detail="Failed to generate response from language model"
        )

# =========================
# MAIN QUERY ENDPOINT
# =========================
# =========================
# MAIN QUERY ENDPOINT
# =========================
@app.post("/query", response_model=QueryResponse)
async def query_documents(req: QueryRequest):
    """
    Main endpoint: Query ChromaDB and generate answer from stored documents
    """
    request_id = str(uuid.uuid4())[:8]
    validate_user_id(req.user_id)
    
    question = req.question.strip()
    logger.info(f"[{request_id}] 🔍 New Query | User: {req.user_id} | Question: {question}")
    
    # Step 1: Typo Correction
    corrected_question, corrections = correct_question(question)
    if corrections:
        logger.info(f"[{request_id}] ✏️ Typo corrections: {', '.join(corrections)}")
    
    # Step 2: Get collections based on user_id
    try:
        if req.user_id == "anonymous":
            # 🔥 SEARCH ALL COLLECTIONS
            logger.info(f"[{request_id}] 🌍 Searching ALL collections")
            all_collections = chroma_client.list_collections()
            
            if not all_collections:
                logger.warning(f"[{request_id}] ❌ No collections found in database")
                return QueryResponse(
                    answer="I don't have any documents in my knowledge base yet. Please upload some documents first.",
                    sources=[],
                    has_sources=False,
                    corrected_question=None,
                    request_id=request_id,
                    metadata={"total_documents": 0, "chunks_analyzed": 0}
                )
            
            # Aggregate results from all collections
            all_docs = []
            all_metadatas = []
            all_distances = []
            total_docs = 0
            
            query_embedding = embed_query(corrected_question)
            
            for collection in all_collections:
                try:
                    collection_data = collection.get()
                    collection_size = len(collection_data["ids"])
                    total_docs += collection_size
                    
                    if collection_size == 0:
                        continue
                    
                    logger.info(f"[{request_id}] 📚 Searching collection '{collection.name}' ({collection_size} chunks)")
                    
                    # Query this collection
                    n_results = min(collection_size, req.top_k * TOP_K_MULTIPLIER)
                    results = collection.query(
                        query_embeddings=[query_embedding],
                        n_results=n_results,
                    )
                    
                    all_docs.extend(results["documents"][0])
                    all_metadatas.extend(results["metadatas"][0])
                    all_distances.extend(results["distances"][0])
                    
                except Exception as e:
                    logger.warning(f"[{request_id}] ⚠️ Error querying collection '{collection.name}': {e}")
                    continue
            
            if total_docs == 0:
                logger.warning(f"[{request_id}] ❌ No documents in any collection")
                return QueryResponse(
                    answer="I don't have any documents in my knowledge base yet. Please upload some documents first.",
                    sources=[],
                    has_sources=False,
                    corrected_question=None,
                    request_id=request_id,
                    metadata={"total_documents": 0, "chunks_analyzed": 0}
                )
            
            docs = all_docs
            metadatas = all_metadatas
            distances = all_distances
            
            logger.info(f"[{request_id}] 📊 Total documents across all collections: {total_docs}")
            
        else:
            # Search user-specific collection
            collection = chroma_client.get_or_create_collection(
                name=f"user_{req.user_id}",
                metadata={"hnsw:space": "cosine"}
            )
            
            collection_data = collection.get()
            total_docs = len(collection_data["ids"])
            
            if total_docs == 0:
                logger.warning(f"[{request_id}] ❌ No documents in collection")
                return QueryResponse(
                    answer="I don't have any documents in my knowledge base yet. Please upload some documents first.",
                    sources=[],
                    has_sources=False,
                    corrected_question=None,
                    request_id=request_id,
                    metadata={"total_documents": 0, "chunks_analyzed": 0}
                )
            
            logger.info(f"[{request_id}] 📚 Collection has {total_docs} chunks")
            
            query_embedding = embed_query(corrected_question)
            n_results = min(total_docs, req.top_k * TOP_K_MULTIPLIER)
            
            results = collection.query(
                query_embeddings=[query_embedding],
                n_results=n_results,
            )
            
            docs = results["documents"][0]
            metadatas = results["metadatas"][0]
            distances = results["distances"][0]
    
    except Exception as e:
        logger.error(f"[{request_id}] ❌ ChromaDB error: {e}")
        raise HTTPException(status_code=500, detail="Database connection error")
    
    logger.info(f"[{request_id}] 🔍 Analyzing {len(docs)} chunks (threshold={SIMILARITY_THRESHOLD})")
    
    # Step 5: Score and filter chunks (SAME AS BEFORE)
    scored_chunks = []
    
    for idx, (doc, meta, dist) in enumerate(zip(docs, metadatas, distances)):
        similarity_score = 1 - dist
        preview = doc[:80].replace("\n", " ")
        
        logger.info(
            f"[{request_id}] Chunk {idx+1}/{len(docs)}: "
            f"Score={similarity_score:.3f} | "
            f"File={meta.get('filename', 'unknown')} | "
            f"Preview: {preview}..."
        )
        
        if similarity_score >= SIMILARITY_THRESHOLD:
            logger.info(f"[{request_id}]   ✅ ACCEPTED (score >= {SIMILARITY_THRESHOLD})")
            scored_chunks.append((doc, meta, similarity_score))
        else:
            logger.info(f"[{request_id}]   ❌ REJECTED (score < {SIMILARITY_THRESHOLD})")
    
    scored_chunks.sort(key=lambda x: x[2], reverse=True)
    
    logger.info(f"[{request_id}] 📊 Found {len(scored_chunks)} relevant chunks above threshold")
    
    # Step 6: Handle no relevant chunks found
    if not scored_chunks:
        logger.warning(f"[{request_id}] ⚠️ No chunks above similarity threshold")
        return QueryResponse(
            answer="I don't have enough information in my knowledge base to answer this question. The available documents may not contain relevant information about your query.",
            sources=[],
            has_sources=False,
            corrected_question=corrected_question if corrections else None,
            request_id=request_id,
            metadata={
                "total_documents": total_docs,
                "chunks_analyzed": len(docs),
                "chunks_above_threshold": 0
            }
        )
    
    # Step 7: Build context from top chunks
    context = build_context(scored_chunks, req.top_k, MAX_CONTEXT_CHARS)
    
    # Step 8: Create LLM messages with context
    messages = create_llm_messages(context, question, req.conversation_history)
    
    # Step 9: Generate answer
    answer = generate_answer(messages)
    
    # Step 10: Prepare source information
    source_infos = []
    used_files = set()
    
    for idx, (doc, meta, score) in enumerate(scored_chunks[:req.top_k]):
        filename = meta.get("filename", "unknown")
        used_files.add(filename)
        
        source_infos.append(SourceInfo(
            filename=filename,
            chunk_index=meta.get("chunk_index", idx),
            relevance_score=round(score, 3),
            preview=doc[:150].replace("\n", " ") + ("..." if len(doc) > 150 else "")
        ))
    
    logger.info(f"[{request_id}] ✅ Generated answer from files: {list(used_files)}")
    
    return QueryResponse(
        answer=answer,
        sources=source_infos,
        has_sources=True,
        corrected_question=corrected_question if corrections else None,
        request_id=request_id,
        metadata={
            "total_documents": total_docs,
            "chunks_analyzed": len(docs),
            "chunks_above_threshold": len(scored_chunks),
            "chunks_used": len(source_infos),
            "files_used": list(used_files)
        }
    )

# =========================
# HEALTH CHECK
# =========================
@app.get("/health")
async def health_check():
    """Health check endpoint"""
    return {
        "status": "healthy",
        "service": "ChromaDB Query Assistant",
        "chroma_initialized": chroma_client is not None,
        "embedding_model": "all-MiniLM-L6-v2",
        "llm_model": "llama-3.1-8b-instant"
    }

@app.get("/")
async def root():
    """Root endpoint with API information"""
    return {
        "message": "ChromaDB Query Assistant API",
        "version": "1.0.0",
        "endpoints": {
            "/query": "POST - Query documents from ChromaDB",
            "/health": "GET - Health check",
            "/docs": "GET - Interactive API documentation"
        }
    }

# =========================
# RUN APPLICATION
# =========================
if __name__ == "__main__":
    import uvicorn
    
    logger.info("🚀 Starting ChromaDB Query Assistant...")
    logger.info(f"📊 Similarity Threshold: {SIMILARITY_THRESHOLD}")
    logger.info(f"📝 Max Context Characters: {MAX_CONTEXT_CHARS}")
    
    uvicorn.run(
        app,
        host="0.0.0.0",
        port=8000,
        log_level="info"
    )