from fastapi import FastAPI, UploadFile, File, HTTPException, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel, Field, field_validator
from starlette.concurrency import run_in_threadpool
from contextlib import asynccontextmanager
import chromadb
from sentence_transformers import SentenceTransformer
import PyPDF2
import io
import os
import re
import uuid
from typing import List, Optional
from datetime import datetime
from groq import Groq
import logging
from dotenv import load_dotenv
from functools import lru_cache

load_dotenv()
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

# ============================================================================
# SECURITY & CONFIGURATION
# ============================================================================

# File size limits (10MB default)
MAX_FILE_SIZE = int(os.getenv("MAX_FILE_SIZE", 10 * 1024 * 1024))
MAX_CONTEXT_CHARS = int(os.getenv("MAX_CONTEXT_CHARS", 4000))

# RAG Configuration - LOWERED DEFAULT THRESHOLD
SIMILARITY_THRESHOLD = float(os.getenv("SIMILARITY_THRESHOLD", "0.12"))
CHUNK_SIZE = int(os.getenv("CHUNK_SIZE", "600"))
CHUNK_OVERLAP = int(os.getenv("CHUNK_OVERLAP", "100"))

# CORS - Allow wildcard for development
ALLOWED_ORIGINS_STR = os.getenv("ALLOWED_ORIGINS", "http://localhost:5173,http://localhost:3000")
ALLOWED_ORIGINS = ALLOWED_ORIGINS_STR.split(",") if ALLOWED_ORIGINS_STR != "*" else ["*"]

# Global models
embedding_model = None
groq_client = None
chroma_client = None

# ============================================================================
# SECURITY: ID VALIDATION
# ============================================================================

def validate_id(value: str, name: str) -> str:
    """
    Validate user_id and document_id to prevent injection attacks.
    Only allows alphanumeric, underscore, hyphen (3-50 chars)
    """
    if not value or not isinstance(value, str):
        raise HTTPException(status_code=400, detail=f"Invalid {name}: empty or not a string")
    
    if not re.match(r"^[a-zA-Z0-9_-]{3,50}$", value):
        raise HTTPException(
            status_code=400,
            detail=f"Invalid {name}: must be 3-50 chars, alphanumeric, underscore, or hyphen only"
        )
    return value

# ============================================================================
# LIFESPAN & APP SETUP
# ============================================================================

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize models on startup, cleanup on shutdown"""
    global embedding_model, groq_client, chroma_client
    
    logger.info("🚀 Starting VBIT RAG Assistant (Production Mode)...")
    
    # Initialize models
    embedding_model = SentenceTransformer('all-MiniLM-L6-v2')
    logger.info("✅ Embedding model loaded")
    
    groq_api_key = os.getenv("GROQ_API_KEY")
    if groq_api_key:
        groq_client = Groq(api_key=groq_api_key)
        logger.info("✅ Groq client initialized")
    else:
        logger.warning("⚠️ GROQ_API_KEY not found - LLM features disabled")
    
    chroma_client = chromadb.PersistentClient(path="./vbit_data")
    logger.info("✅ ChromaDB initialized")
    logger.info(f"📊 Similarity Threshold: {SIMILARITY_THRESHOLD}")
    logger.info(f"🌐 CORS Origins: {ALLOWED_ORIGINS}")
    
    yield
    
    logger.info("🛑 Shutting down gracefully...")

app = FastAPI(
    title="VBIT RAG Assistant",
    version="2.2 - Debug Mode",
    lifespan=lifespan
)

# ============================================================================
# MIDDLEWARE
# ============================================================================

# CORS - Handle wildcard properly
allow_all = ALLOWED_ORIGINS[0] == "*"

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False if allow_all else True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["*"],
    max_age=3600,
)

# PERFORMANCE: Response compression
app.add_middleware(GZipMiddleware, minimum_size=1000)

# ============================================================================
# PYDANTIC MODELS WITH VALIDATION
# ============================================================================

class Message(BaseModel):
    role: str = Field(..., pattern="^(user|assistant)$")
    content: str = Field(..., min_length=1, max_length=5000)

class QueryRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=500)
    user_id: str = Field(..., min_length=3, max_length=50)
    top_k: int = Field(default=5, ge=1, le=20)
    conversation_history: Optional[List[Message]] = []
    
    @field_validator("user_id")
    @classmethod
    def validate_user_id(cls, v):
        return validate_id(v, "user_id")

class QueryResponse(BaseModel):
    answer: Optional[str] = None
    sources: List[dict]
    has_sources: bool = False
    message: Optional[str] = None
    corrected_question: Optional[str] = None
    request_id: Optional[str] = None

class UploadResponse(BaseModel):
    status: str
    message: str
    chunks_count: int
    document_id: str

# ============================================================================
# CACHED UTILITIES
# ============================================================================

@lru_cache(maxsize=1)
def get_typo_corrections():
    """Comprehensive typo dictionary covering all document types"""
    return {
        # Institution & Location
        'vbit': ['vbi', 'vibt', 'vit', 'vbti', 'vbity', 'vbitt'],
        'located': ['locted', 'loacted', 'locatd', 'loaction', 'loacted'],
        'hyderabad': ['hydrabad', 'hyderabd', 'hydrabad', 'hyd'],
        'ghatkesar': ['gatkesar', 'ghatkesar', 'gatkeser', 'ghatkeser'],
        'address': ['adress', 'addres', 'adres', 'addrees'],
        'campus': ['campas', 'campuss', 'campu'],
        
        # Academic Programs
        'engineering': ['enginering', 'engeering', 'engineerin'],
        'technology': ['tecnology', 'technolgy', 'techology'],
        'computer': ['compter', 'computr', 'comp', 'comptr'],
        'science': ['scince', 'sceince', 'scienc'],
        'mechanical': ['mechenical', 'machanical', 'mechaincal'],
        'electrical': ['electical', 'electricl', 'electrial'],
        'electronics': ['electroncs', 'electronis', 'electronic'],
        'civil': ['civl', 'ciivil', 'cival'],
        'information': ['informaton', 'infomation', 'informatn'],
        'biotechnology': ['biotech', 'biotechnolgy', 'bio-tech'],
        'artificial': ['artifical', 'artficial', 'artifcial'],
        'intelligence': ['inteligence', 'intelligance', 'intellgence'],
        'data': ['deta', 'dat'],
        'machine': ['machiene', 'machin', 'machne'],
        'learning': ['lerning', 'learnig', 'learing'],
        
        # Admissions & Eligibility
        'admission': ['addmission', 'admision', 'admissio', 'admisn'],
        'eligibility': ['eligibilty', 'eligibilit', 'eligbility', 'eligibilty'],
        'requirements': ['requirments', 'requiremnts', 'requiremnt'],
        'criteria': ['criterea', 'critera', 'criterias'],
        'entrance': ['entrence', 'entrace', 'enternce'],
        'examination': ['examinaton', 'examintion', 'exam'],
        'application': ['aplicaton', 'appliction', 'aplicatn'],
        'registration': ['registraton', 'registraion', 'regestration'],
        'documents': ['documets', 'documnt', 'documnts'],
        'certificate': ['certficate', 'certificat', 'certifcate'],
        'marksheet': ['marksheat', 'mark-sheet', 'markshet'],
        'transcript': ['transcpt', 'transcrpt', 'transcirpt'],
        
        # Fees & Finance
        'fees': ['fee', 'fess', 'fes', 'feess'],
        'tuition': ['tution', 'tuition', 'tuiton'],
        'scholarship': ['scholorship', 'scholarshp', 'scholrship'],
        'financial': ['finacial', 'financal', 'finanical'],
        'payment': ['paymet', 'paymnt', 'paymnet'],
        'installment': ['instalmet', 'installmnt', 'instalmnt'],
        'refund': ['refnd', 'refudn', 'refun'],
        'concession': ['concesson', 'concesion', 'concssion'],
        
        # Facilities & Infrastructure
        'facilities': ['facalities', 'facilites', 'faclities', 'facilty'],
        'infrastructure': ['infrastracture', 'infrastrcture', 'infra'],
        'library': ['libary', 'librry', 'libray'],
        'laboratory': ['laboratry', 'lab', 'laboraty'],
        'hostel': ['hostle', 'hostl', 'hostell', 'hostl'],
        'accommodation': ['accomodation', 'acommodation', 'acomodation'],
        'cafeteria': ['caffeteria', 'cafetria', 'cafetera'],
        'gymnasium': ['gym', 'gymnaseium', 'gymnasim'],
        'auditorium': ['auditorim', 'auditorium', 'auditorim'],
        'playground': ['playgrond', 'play-ground', 'playgound'],
        'transport': ['trasport', 'transprt', 'tranport'],
        'wifi': ['wi-fi', 'wify', 'wi fi'],
        
        # Faculty & Staff
        'faculty': ['facuty', 'faculity', 'facultt'],
        'professor': ['proffesor', 'profesor', 'prof'],
        'assistant': ['assitant', 'assistnt', 'assisant'],
        'associate': ['assoicate', 'asociate', 'assocate'],
        'department': ['departmnt', 'deparment', 'departmet', 'dept'],
        'qualification': ['qualifcation', 'qualificaton', 'qualfication'],
        'experience': ['experiance', 'experince', 'experienc'],
        
        # Placements & Career
        'placement': ['placment', 'plcement', 'placemnt', 'placemnts'],
        'recruitment': ['recrutment', 'recruitmnt', 'recruitmet'],
        'internship': ['intership', 'internshp', 'internsip'],
        'training': ['traning', 'trainng', 'trainin'],
        'companies': ['companys', 'companes', 'compnies'],
        'package': ['pakage', 'packge', 'pacakge'],
        'salary': ['salery', 'sallary', 'salry'],
        'interview': ['interveiw', 'intervew', 'intrveiw'],
        'career': ['carrer', 'carier', 'carreer'],
        
        # Courses & Curriculum
        'courses': ['corses', 'cources', 'cours', 'cource'],
        'curriculum': ['curiculum', 'curriculam', 'curriclum'],
        'semester': ['semster', 'semestr', 'sem'],
        'syllabus': ['sylabus', 'syllbus', 'syallbus'],
        'subjects': ['subjcts', 'subects', 'subjet'],
        'credits': ['credts', 'creidts', 'credit'],
        'elective': ['electve', 'elctive', 'elective'],
        'practical': ['practcal', 'practicl', 'practial'],
        'theory': ['theroy', 'theor', 'theorry'],
        'project': ['projet', 'projct', 'proect'],
        'assignment': ['asignment', 'assignmnt', 'assignmet'],
        
        # Academic Performance
        'percentage': ['persentage', 'percentge', 'percntage'],
        'grade': ['graed', 'gread', 'grd'],
        'marks': ['mark', 'mrks'],
        'result': ['reslt', 'rsult', 'reult'],
        'performance': ['performace', 'performnce', 'perfrmnce'],
        'achievement': ['achievment', 'acheivement', 'achivement'],
        
        # Research & Innovation
        'research': ['resarch', 'reserch', 'researh'],
        'innovation': ['inovation', 'innovaton', 'inovatn'],
        'publication': ['publicaton', 'publiction', 'publictn'],
        'journal': ['jurnal', 'journl', 'jernal'],
        'conference': ['conferance', 'confrence', 'conferece'],
        'patent': ['patnt', 'pattent', 'ptent'],
        
        # Student Services
        'registration': ['registraton', 'regestration', 'registraion'],
        'schedule': ['shedule', 'schedual', 'schedul'],
        'timetable': ['time-table', 'timetble', 'time table'],
        'attendance': ['attendence', 'attendnce', 'attandance'],
        'counseling': ['counselling', 'counsling', 'counseling'],
        'guidance': ['guidnce', 'guidence', 'guidace'],
        
        # Contact & Communication
        'contact': ['contct', 'cantact', 'contat', 'cotact'],
        'email': ['e-mail', 'emal', 'emial'],
        'phone': ['fone', 'phon', 'telefone'],
        'website': ['web-site', 'webiste', 'web site'],
        'office': ['offce', 'oficce', 'ofice'],
        
        # General Terms
        'available': ['availble', 'availabe', 'avaliable', 'availabl'],
        'procedure': ['proceduer', 'procedre', 'proceedure'],
        'process': ['proces', 'proccess', 'processs'],
        'duration': ['duraton', 'duartion', 'duratn'],
        'description': ['descriptin', 'descrption', 'descriptn'],
        'details': ['detials', 'detils', 'detals'],
        'specific': ['specifc', 'specfic', 'speficic'],
        'general': ['genral', 'generl', 'genaral'],
        'important': ['importent', 'importnt', 'importat'],
        'necessary': ['necesary', 'neccesary', 'neccessary'],
        'complete': ['complet', 'complte', 'compleete'],
        'document': ['documnt', 'docment', 'documet'],
        'original': ['orignal', 'originl', 'origional'],
        'xerox': ['zerox', 'xeroks', 'zeroks'],
        'photocopy': ['foto-copy', 'photo-copy', 'fotocopy'],
    }

@lru_cache(maxsize=1000)
def get_query_embedding_cached(question: str) -> tuple:
    """Cache query embeddings"""
    embedding = embedding_model.encode([question], show_progress_bar=False)[0]
    return tuple(embedding.tolist())

# ============================================================================
# HELPER FUNCTIONS
# ============================================================================

def extract_text_from_pdf(pdf_file: bytes) -> str:
    """Extract text from PDF - CPU-bound"""
    try:
        pdf_reader = PyPDF2.PdfReader(io.BytesIO(pdf_file))
        text = ""
        for page in pdf_reader.pages:
            content = page.extract_text()
            if content:
                text += content + "\n"
        return text
    except Exception as e:
        logger.error(f"PDF extraction error: {e}")
        raise HTTPException(status_code=400, detail=f"Failed to extract PDF text: {str(e)}")

def get_chunks_semantic(text: str, size: int = CHUNK_SIZE, overlap: int = CHUNK_OVERLAP) -> List[str]:
    """Semantic chunking with paragraph awareness"""
    paragraphs = text.split('\n\n')
    chunks = []
    current_chunk = ""
    
    for para in paragraphs:
        para = para.strip()
        if not para:
            continue
            
        if len(current_chunk) + len(para) + 2 <= size:
            current_chunk += para + "\n\n"
        else:
            if current_chunk:
                chunks.append(current_chunk.strip())
            
            if len(para) > size:
                sentences = para.replace('. ', '.|').split('|')
                temp_chunk = ""
                for sent in sentences:
                    if len(temp_chunk) + len(sent) <= size:
                        temp_chunk += sent + " "
                    else:
                        if temp_chunk:
                            chunks.append(temp_chunk.strip())
                        temp_chunk = sent + " "
                if temp_chunk:
                    current_chunk = temp_chunk
            else:
                current_chunk = para + "\n\n"
    
    if current_chunk:
        chunks.append(current_chunk.strip())
    
    # QUALITY: Filter very short chunks (< 120 chars hurt embeddings)
    return [c for c in chunks if len(c) >= 120]

def generate_embeddings_batch(texts: List[str]) -> List[List[float]]:
    """Generate embeddings - CPU-bound"""
    try:
        embeddings = embedding_model.encode(texts, show_progress_bar=False)
        return embeddings.tolist()
    except Exception as e:
        logger.error(f"Embedding error: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to generate embeddings: {str(e)}")

def merge_adjacent_chunks(chunks: List[str], metadata: List[dict]) -> tuple:
    """
    QUALITY IMPROVEMENT: Merge adjacent chunks from same document
    Better context for LLM
    """
    merged_chunks = []
    merged_metadata = []
    
    i = 0
    while i < len(chunks):
        current_chunk = chunks[i]
        current_meta = metadata[i]
        
        # Check if next chunk is adjacent (same file, consecutive index)
        if i + 1 < len(chunks):
            next_meta = metadata[i + 1]
            if (current_meta['filename'] == next_meta['filename'] and
                current_meta['chunk_index'] + 1 == next_meta['chunk_index']):
                # Merge
                current_chunk += "\n" + chunks[i + 1]
                i += 2  # Skip next chunk
            else:
                i += 1
        else:
            i += 1
        
        merged_chunks.append(current_chunk)
        merged_metadata.append(current_meta)
    
    return merged_chunks, merged_metadata

# ============================================================================
# API ENDPOINTS
# ============================================================================

@app.get("/")
def read_root():
    return {
        "message": "VBIT RAG Assistant (Debug Mode)",
        "version": "2.2",
        "similarity_threshold": SIMILARITY_THRESHOLD,
        "cors_origins": ALLOWED_ORIGINS,
        "endpoints": {
            "upload": "/upload",
            "query": "/query",
            "stats": "/stats/{user_id}",
            "debug": "/debug/{user_id}",
            "health": "/health"
        }
    }

@app.get("/health")
def health_check():
    return {
        "status": "healthy",
        "groq_configured": bool(groq_client),
        "embedding_model": "all-MiniLM-L6-v2",
        "storage": "persistent",
        "similarity_threshold": SIMILARITY_THRESHOLD,
        "max_file_size_mb": MAX_FILE_SIZE / (1024 * 1024)
    }

@app.get("/stats/{user_id}")
def get_user_stats(user_id: str):
    """User statistics endpoint"""
    try:
        user_id = validate_id(user_id, "user_id")
        collection = chroma_client.get_or_create_collection(name=f"user_{user_id}")
        all_docs = collection.get()
        
        if not all_docs['ids']:
            return {
                "user_id": user_id,
                "documents": 0,
                "total_chunks": 0,
                "message": "No documents uploaded"
            }
        
        docs = {}
        for meta in all_docs['metadatas']:
            fn = meta['filename']
            docs[fn] = docs.get(fn, 0) + 1
        
        return {
            "user_id": user_id,
            "documents": len(docs),
            "total_chunks": len(all_docs['ids']),
            "document_details": docs,
            "storage_path": "./vbit_data"
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/debug/{user_id}")
def debug_user_data(user_id: str):
    """Debug endpoint"""
    try:
        user_id = validate_id(user_id, "user_id")
        collection = chroma_client.get_or_create_collection(name=f"user_{user_id}")
        all_docs = collection.get()
        
        if not all_docs['ids']:
            return {
                "user_id": user_id,
                "status": "❌ NO DOCUMENTS",
                "total_chunks": 0
            }
        
        files = {}
        for meta in all_docs['metadatas']:
            fn = meta['filename']
            files[fn] = files.get(fn, 0) + 1
        
        return {
            "user_id": user_id,
            "status": "✅ DOCUMENTS FOUND",
            "total_chunks": len(all_docs['ids']),
            "documents": files
        }
    except Exception as e:
        return {"error": str(e)}

@app.post("/upload", response_model=UploadResponse)
async def upload_document(
    file: UploadFile = File(...),
    user_id: str = Form(...),
    document_id: str = Form(...)
):
    """
    SECURED: Upload with validation and size limits
    """
    user_id = validate_id(user_id, "user_id")
    document_id = validate_id(document_id, "document_id")
    
    if not file.filename.endswith('.pdf'):
        raise HTTPException(status_code=400, detail="Only PDF files supported")
    
    try:
        request_id = str(uuid.uuid4())[:8]
        logger.info(f"[{request_id}] 📤 UPLOAD: {file.filename} (user: {user_id})")
        
        pdf_content = await file.read()
        
        if len(pdf_content) > MAX_FILE_SIZE:
            raise HTTPException(
                status_code=413,
                detail=f"File too large. Max size: {MAX_FILE_SIZE / (1024*1024):.1f}MB"
            )
        
        logger.info(f"[{request_id}] File size: {len(pdf_content) / 1024:.1f}KB")
        
        text = await run_in_threadpool(extract_text_from_pdf, pdf_content)
        
        if not text.strip():
            raise HTTPException(status_code=400, detail="PDF contains no extractable text")
        
        chunks = get_chunks_semantic(text, size=CHUNK_SIZE, overlap=CHUNK_OVERLAP)
        logger.info(f"[{request_id}] ✂️ Created {len(chunks)} chunks")
        
        if not chunks:
            raise HTTPException(status_code=400, detail="Failed to create chunks")
        
        embeddings = await run_in_threadpool(generate_embeddings_batch, chunks)
        
        collection = chroma_client.get_or_create_collection(
            name=f"user_{user_id}",
            metadata={"hnsw:space": "cosine"}
        )
        
        collection.add(
            embeddings=embeddings,
            documents=chunks,
            metadatas=[{
                "document_id": document_id,
                "filename": file.filename,
                "chunk_index": i,
                "upload_time": datetime.now().isoformat()
            } for i in range(len(chunks))],
            ids=[f"{document_id}_chunk_{i}" for i in range(len(chunks))]
        )
        
        logger.info(f"[{request_id}] ✅ SUCCESS: {len(chunks)} chunks stored")
        
        return UploadResponse(
            status="success",
            message=f"Successfully processed {file.filename}",
            chunks_count=len(chunks),
            document_id=document_id
        )
    
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Upload error: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/query", response_model=QueryResponse)
async def query_documents(request: QueryRequest):
    """
    PRODUCTION: Query with DEBUG LOGGING
    """
    request_id = str(uuid.uuid4())[:8]
    
    try:
        if not groq_client:
            return QueryResponse(
                answer=None,
                sources=[],
                has_sources=False,
                message="LLM service unavailable. Please contact administrator.",
                request_id=request_id
            )
        
        question = request.question.strip()
        
        logger.info(f"[{request_id}] 🔍 QUERY: '{question}' (user: {request.user_id})")
        
        # Early greeting detection
        greetings = ['hi', 'hello', 'hey', 'thanks', 'thank you', 'bye']
        if len(question) <= 15 and any(g in question.lower() for g in greetings):
            logger.info(f"[{request_id}] 💬 Greeting detected")
            
            if any(g in question.lower() for g in ['hi', 'hello', 'hey']):
                answer = "Hello! I'm your VBIT Assistant. How can I help you today?"
            elif 'thank' in question.lower():
                answer = "You're welcome! Feel free to ask more questions."
            else:
                answer = "I'm here to help!"
            
            return QueryResponse(
                answer=answer,
                sources=[],
                has_sources=False,
                request_id=request_id
            )
        
        collection = chroma_client.get_or_create_collection(name=f"user_{request.user_id}")
        all_docs = collection.get()
        
        has_documents = bool(all_docs['ids'])
        
        if has_documents:
            # AUTO-CORRECT TYPOS
            corrected_question = question.lower()
            corrections_made = []
            typo_map = get_typo_corrections()
            
            for correct, typos in typo_map.items():
                for typo in typos:
                    if typo in corrected_question:
                        corrected_question = corrected_question.replace(typo, correct)
                        corrections_made.append(f"{typo}→{correct}")
            
            if corrections_made:
                logger.info(f"[{request_id}] 📝 Corrected: {', '.join(corrections_made)}")
            
            search_question = corrected_question if corrections_made else question
            
            query_embedding = list(get_query_embedding_cached(search_question))
            
            n_results = min(request.top_k * 3, len(all_docs['ids']))
            
            results = collection.query(
                query_embeddings=[query_embedding],
                n_results=n_results
            )
            
            # 🆕 DEBUG: Show ALL chunk scores
            scored_chunks = []
            
            if results['documents'] and results['documents'][0]:
                logger.info(f"[{request_id}] 🔍 Analyzing {len(results['documents'][0])} chunks...")
                
                for idx, (chunk, meta, dist) in enumerate(zip(
                    results['documents'][0],
                    results['metadatas'][0],
                    results['distances'][0]
                )):
                    similarity = 1 - dist
                    
                    # 🆕 DEBUG LOG - Show every chunk
                    logger.info(
                        f"[{request_id}] Chunk {idx+1}/{len(results['documents'][0])}: "
                        f"Score={similarity:.3f} (threshold={SIMILARITY_THRESHOLD}) | "
                        f"File={meta['filename']} | "
                        f"Preview: {chunk[:80].replace(chr(10), ' ')}..."
                    )
                    
                    if len(chunk) < 120:
                        similarity -= 0.05
                        logger.info(f"[{request_id}]   ⚠️ Penalized short chunk: {similarity:.3f}")
                    
                    if similarity >= SIMILARITY_THRESHOLD:
                        scored_chunks.append((chunk, meta, similarity))
                        logger.info(f"[{request_id}]   ✅ ACCEPTED (above threshold)")
                    else:
                        logger.info(f"[{request_id}]   ❌ REJECTED (below threshold)")
            
            scored_chunks.sort(key=lambda x: x[2], reverse=True)
            
            logger.info(f"[{request_id}] 📊 Found {len(scored_chunks)} relevant chunks (threshold={SIMILARITY_THRESHOLD})")
            
            if scored_chunks:
                top_chunks = [x[0] for x in scored_chunks[:request.top_k]]
                top_metadata = [x[1] for x in scored_chunks[:request.top_k]]
                
                merged_chunks, merged_metadata = merge_adjacent_chunks(top_chunks, top_metadata)
                
                context = "\n\n---\n\n".join([
                    f"[{meta['filename']}, Section {meta['chunk_index']+1}]\n{chunk}"
                    for chunk, meta in zip(merged_chunks, merged_metadata)
                ])
                
                if len(context) > MAX_CONTEXT_CHARS:
                    context = context[:MAX_CONTEXT_CHARS] + "\n...[truncated]"
                
                messages = [
                    {
                        "role": "system",
                        "content": (
                            "You are VBIT Assistant. "
                            "RULES: Use ONLY provided context. "
                            "If not in context, say 'I don't have that information.' "
                            "Be concise (2-4 sentences)."
                        )
                    }
                ]
                
                if request.conversation_history:
                    for msg in request.conversation_history[-4:]:
                        messages.append({"role": msg.role, "content": msg.content})
                
                messages.append({
                    "role": "user",
                    "content": f"Context:\n{context}\n\nQuestion: {question}"
                })
                
                try:
                    chat_completion = groq_client.chat.completions.create(
                        messages=messages,
                        model="llama-3.1-8b-instant",
                        temperature=0.2,
                        max_tokens=400
                    )
                    
                    answer = chat_completion.choices[0].message.content.strip()
                    
                except Exception as llm_error:
                    logger.error(f"[{request_id}] LLM error: {llm_error}")
                    return QueryResponse(
                        answer=None,
                        sources=[],
                        has_sources=False,
                        message="LLM temporarily unavailable. Please try again.",
                        request_id=request_id
                    )
                
                sources = []
                seen_files = set()
                for chunk, meta, score in scored_chunks[:request.top_k]:
                    if meta['filename'] not in seen_files:
                        sources.append({
                            "filename": meta['filename'],
                            "chunk_index": meta['chunk_index'],
                            "relevance_score": round(score, 3)
                        })
                        seen_files.add(meta['filename'])
                
                logger.info(f"[{request_id}] ✅ Answered from: {list(seen_files)}")
                
                return QueryResponse(
                    answer=answer,
                    sources=sources,
                    has_sources=True,
                    corrected_question=search_question if corrections_made else None,
                    request_id=request_id
                )
            
            else:
                logger.warning(f"[{request_id}] ⚠️ No chunks above threshold {SIMILARITY_THRESHOLD}")
                return QueryResponse(
                    answer=None,
                    sources=[],
                    has_sources=False,
                    message=f"Couldn't find information about '{question}' in your documents. Try lowering similarity threshold.",
                    request_id=request_id
                )
        
        else:
            logger.warning(f"[{request_id}] No documents for user")
            return QueryResponse(
                answer=None,
                sources=[],
                has_sources=False,
                message="No documents uploaded. Please upload PDFs first.",
                request_id=request_id
            )
    
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"[{request_id}] ❌ Error: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.delete("/documents/{user_id}/{document_id}")
async def delete_document(user_id: str, document_id: str):
    """Delete document with validation"""
    try:
        user_id = validate_id(user_id, "user_id")
        document_id = validate_id(document_id, "document_id")
        
        collection = chroma_client.get_or_create_collection(name=f"user_{user_id}")
        results = collection.get(where={"document_id": document_id})
        
        if results['ids']:
            collection.delete(ids=results['ids'])
            logger.info(f"🗑️ Deleted {len(results['ids'])} chunks (doc: {document_id})")
            return {"status": "success", "message": f"Deleted {len(results['ids'])} chunks"}
        else:
            return {"status": "success", "message": "No chunks found"}
    
    except Exception as e:
        logger.error(f"Delete error: {e}")
        raise HTTPException(status_code=500, detail=str(e))

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)